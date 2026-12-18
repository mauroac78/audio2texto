from __future__ import annotations

import html
import re
from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from app.core.errors import AppError
from app.pipeline.translation.chunking import (
    group_segments_for_translation,
    redistribute_translation,
)
from app.pipeline.translation.lang_codes import (
    CORE_MULTILINGUAL_CODES,
    FAKE_SUPPORTED_CODES,
    normalize_iso,
    to_flores200,
    to_language_name,
    to_m2m100_code,
    to_madlad_tag,
)
from app.pipeline.types import Segment


@dataclass(frozen=True)
class TranslationPair:
    """Directed translation pair with optional English pivot flag."""

    source: str
    target: str
    pivot: bool = False

    def to_dict(self) -> dict[str, Any]:
        return {"source": self.source, "target": self.target, "pivot": self.pivot}


_CT2_BATCH = 64


def _translate_ct2(
    translator: Any,
    tokens: list[list[str]],
    on_progress: Callable[[float], None] | None = None,
    target_prefix: list[list[str]] | None = None,
) -> list[Any]:
    """CTranslate2 in batches, to say how far along it is and not hold a long text at once."""
    out: list[Any] = []
    for start in range(0, len(tokens), _CT2_BATCH):
        end = start + _CT2_BATCH
        prefix = target_prefix[start:end] if target_prefix is not None else None
        out.extend(translator.translate_batch(tokens[start:end], target_prefix=prefix, beam_size=4))
        if on_progress is not None:
            on_progress(len(out) / len(tokens))
    return out


class TranslationEngine(Protocol):
    """Protocol implemented by offline translation backends (§3.2-4)."""

    backend_name: str

    def available_pairs(self) -> list[TranslationPair]: ...

    def supports_pair(self, source_lang: str, target_lang: str) -> bool: ...

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]: ...


def translate_segments(
    engine: TranslationEngine,
    segments: list[Segment],
    source_lang: str,
    target_lang: str,
    max_tokens: int = 256,
    on_progress: Callable[[float], None] | None = None,
) -> tuple[list[Segment], str]:
    """Translate segments in speaker-consistent context blocks preserving timestamps."""
    blocks = group_segments_for_translation(segments, max_tokens=max_tokens)
    block_inputs = [b.text for b in blocks]
    block_outputs = (
        engine.translate_texts(
            block_inputs, source_lang=source_lang, target_lang=target_lang, on_progress=on_progress
        )
        if block_inputs
        else []
    )
    if len(block_outputs) != len(blocks):
        raise RuntimeError(
            f"Translation engine returned {len(block_outputs)} outputs for {len(blocks)} blocks."
        )

    translated_map: dict[int, str] = {}
    for block, tr_text in zip(blocks, block_outputs, strict=True):
        per_seg = redistribute_translation(block.segments, tr_text)
        for seg, part in zip(block.segments, per_seg, strict=True):
            translated_map[id(seg)] = part

    out_segments: list[Segment] = []
    full_parts: list[str] = []
    for seg in segments:
        tr = translated_map.get(id(seg), "")
        if tr:
            full_parts.append(tr)
        out_segments.append(
            Segment(
                id=seg.id,
                source_segment_id=seg.source_segment_id,
                start=seg.start,
                end=seg.end,
                text=seg.text,
                speaker=seg.speaker,
                translated_text=tr or None,
                avg_logprob=seg.avg_logprob,
                no_speech_prob=seg.no_speech_prob,
                flags=list(seg.flags),
                words=list(seg.words),
            )
        )

    return out_segments, " ".join(full_parts).strip()


class FakeTranslationEngine:
    """Deterministic zero-ML translation engine for fast unit/contract/integration tests."""

    backend_name = "fake"

    def __init__(
        self,
        supported_codes: tuple[str, ...] = FAKE_SUPPORTED_CODES,
        fail_mode: bool = False,
    ) -> None:
        self._codes = tuple(supported_codes)
        self.fail_mode = fail_mode

    def available_pairs(self) -> list[TranslationPair]:
        return [
            TranslationPair(source=s, target=t, pivot=False)
            for s in self._codes
            for t in self._codes
            if s != t
        ]

    def supports_pair(self, source_lang: str, target_lang: str) -> bool:
        try:
            s = normalize_iso(source_lang)
            t = normalize_iso(target_lang)
        except ValueError:
            return False
        return s in self._codes and t in self._codes and s != t

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        if self.fail_mode:
            raise RuntimeError("Simulated translation backend failure.")
        tgt = normalize_iso(target_lang)
        out: list[str] = []
        for text in texts:
            out.append(f"[{tgt}] {text.strip()}" if text.strip() else "")
            if on_progress is not None:
                on_progress(len(out) / len(texts))
        return out


class _SubwordNmtBpe:
    """Minimal pure-Python SubwordNMT BPE encoder/decoder for Argos v1.9+ models."""

    _TOKEN_RE = re.compile(r"([.,!?;:()\[\]\"'¡¿])")
    _CLOSE_PUNCT_RE = re.compile(r"\s+([.,!?;:)\]])")
    _OPEN_PUNCT_RE = re.compile(r"([(\[¡¿])\s+")
    _APOS_JOIN_RE = re.compile(r"\s+'(s|m|t|re|ve|ll|d)\b", flags=re.IGNORECASE)

    def __init__(self, codes_path: Path, separator: str = "@@") -> None:
        self.separator = separator
        self.ranks: dict[tuple[str, str], int] = {}
        self._cache: dict[str, list[str]] = {}
        rank = 0
        for line in codes_path.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#version:"):
                continue
            parts = line.split()
            if len(parts) == 2:
                self.ranks[(parts[0], parts[1])] = rank
                rank += 1

    def _encode_word(self, orig: str) -> list[str]:
        if orig in self._cache:
            return self._cache[orig]
        if len(orig) == 1:
            self._cache[orig] = [orig]
            return [orig]
        word = tuple(orig[:-1]) + (orig[-1] + "</w>",)
        while len(word) > 1:
            pairs = [(word[i], word[i + 1]) for i in range(len(word) - 1)]
            best = min(pairs, key=lambda p: self.ranks.get(p, 10**12))
            if best not in self.ranks:
                break
            first, second = best
            new_word: list[str] = []
            i = 0
            while i < len(word):
                if i < len(word) - 1 and word[i] == first and word[i + 1] == second:
                    new_word.append(first + second)
                    i += 2
                else:
                    new_word.append(word[i])
                    i += 1
            word = tuple(new_word)
        tokens: list[str] = []
        for idx, tok in enumerate(word):
            if tok.endswith("</w>"):
                cleaned = tok[:-4]
                if cleaned:
                    tokens.append(cleaned)
            elif idx < len(word) - 1:
                tokens.append(tok + self.separator)
            else:
                tokens.append(tok)
        res = tokens or [orig]
        self._cache[orig] = res
        return res

    def encode_sentence(self, sentence: str) -> list[str]:
        spaced = self._TOKEN_RE.sub(r" \1 ", sentence)
        out: list[str] = []
        for word in spaced.split():
            if (
                len(word) > 2
                and "-" in word
                and not word.startswith("-")
                and not word.endswith("-")
            ):
                subparts = word.split("-")
                for idx, part in enumerate(subparts):
                    if part:
                        out.extend(self._encode_word(part))
                    if idx < len(subparts) - 1:
                        out.append("@-@")
            else:
                out.extend(self._encode_word(word))
        return out

    def decode_tokens(self, tokens: list[str]) -> str:
        filtered = [t for t in tokens if t not in {"<s>", "</s>", "<pad>"}]
        joined = " ".join(filtered)
        joined = html.unescape(joined)
        joined = joined.replace(f"{self.separator} ", "")
        joined = joined.replace(" @-@ ", "-")
        joined = self._CLOSE_PUNCT_RE.sub(r"\1", joined)
        joined = self._OPEN_PUNCT_RE.sub(r"\1", joined)
        joined = self._APOS_JOIN_RE.sub(r"'\1", joined)
        return re.sub(r"\s+", " ", joined).strip()


class ArgosTranslationEngine:
    """Argos OPUS-MT backend executed directly via CTranslate2 + SentencePiece (or argostranslate)."""

    backend_name = "argos"

    def __init__(self, packages_dir: Path | None = None) -> None:
        self.packages_dir = packages_dir

    def _search_dirs(self) -> list[Path]:
        import os  # noqa: PLC0415

        dirs: list[Path] = []
        if self.packages_dir is not None:
            dirs.append(self.packages_dir)
        env_dir = os.environ.get("ARGOS_PACKAGES_DIR")
        if env_dir:
            dirs.append(Path(env_dir))
        dirs.append(Path.home() / ".local" / "share" / "argos-translate" / "packages")
        return dirs

    def available_pairs(self) -> list[TranslationPair]:
        from app.models.manager import discover_argos_pairs  # noqa: PLC0415

        raw_pairs = discover_argos_pairs(self._search_dirs())
        return [
            TranslationPair(
                source=p["source"],
                target=p["target"],
                pivot=bool(p["pivot"]),
            )
            for p in raw_pairs
        ]

    def supports_pair(self, source_lang: str, target_lang: str) -> bool:
        try:
            s = normalize_iso(source_lang)
            t = normalize_iso(target_lang)
        except ValueError:
            return False
        return any(p.source == s and p.target == t for p in self.available_pairs())

    def _find_package_dir(self, source_lang: str, target_lang: str) -> Path | None:
        import json  # noqa: PLC0415

        for base in self._search_dirs():
            if not base or not base.exists() or not base.is_dir():
                continue
            for meta_file in base.rglob("metadata.json"):
                try:
                    data = json.loads(meta_file.read_text(encoding="utf-8"))
                    if (
                        str(data.get("from_code", "")).strip().lower() == source_lang
                        and str(data.get("to_code", "")).strip().lower() == target_lang
                    ):
                        return meta_file.parent
                except Exception:  # noqa: BLE001
                    continue
        return None

    def _translate_direct_ct2(
        self,
        pkg_dir: Path,
        texts: list[str],
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        import json  # noqa: PLC0415
        import re  # noqa: PLC0415
        import ctranslate2  # noqa: PLC0415

        model_dir = pkg_dir / "model"
        if not model_dir.exists():
            raise FileNotFoundError(f"Argos CTranslate2 model directory missing in {pkg_dir}")

        add_source_eos = False
        cfg_file = model_dir / "config.json"
        if cfg_file.exists():
            try:
                cfg = json.loads(cfg_file.read_text(encoding="utf-8"))
                add_source_eos = bool(cfg.get("add_source_eos", False))
            except Exception:  # noqa: BLE001
                add_source_eos = False

        sp_file = pkg_dir / "sentencepiece.model"
        bpe_file = pkg_dir / "bpe.model"
        if not sp_file.exists():
            for cand in ("spiece.model", "source.spm"):
                p = pkg_dir / cand
                if p.exists():
                    sp_file = p
                    break

        translator = ctranslate2.Translator(str(model_dir), device="cpu")
        try:
            sent_split_re = re.compile(r"(?<=[.!?…])\s+")
            sentence_lists: list[list[str] | None] = []
            flat_sentences: list[str] = []
            for text in texts:
                cleaned = text.strip()
                if not cleaned:
                    sentence_lists.append(None)
                    continue
                sents = [s.strip() for s in sent_split_re.split(cleaned) if s.strip()]
                sentence_lists.append(sents)
                flat_sentences.extend(sents)

            if not flat_sentences:
                return [""] * len(texts)

            if sp_file.exists():
                import sentencepiece as spm  # noqa: PLC0415

                sp = spm.SentencePieceProcessor()
                sp.Load(str(sp_file))
                flat_tokens = [
                    sp.EncodeAsPieces(s) + (["</s>"] if add_source_eos else [])
                    for s in flat_sentences
                ]
                translated_batch = _translate_ct2(translator, flat_tokens, on_progress)
                decoded_flat = [
                    sp.DecodePieces(
                        [t for t in list(res.hypotheses[0]) if t not in {"<s>", "</s>"}]
                    ).strip()
                    if res.hypotheses
                    else ""
                    for res in translated_batch
                ]
            elif bpe_file.exists():
                bpe = _SubwordNmtBpe(bpe_file)
                flat_tokens = [
                    bpe.encode_sentence(s) + (["</s>"] if add_source_eos else [])
                    for s in flat_sentences
                ]
                translated_batch = _translate_ct2(translator, flat_tokens, on_progress)
                decoded_flat = [
                    bpe.decode_tokens(list(res.hypotheses[0])) if res.hypotheses else ""
                    for res in translated_batch
                ]
            else:
                raise FileNotFoundError(
                    f"No sentencepiece.model or bpe.model found in {pkg_dir}"
                )

            out: list[str] = []
            cursor = 0
            for sents in sentence_lists:
                if sents is None:
                    out.append("")
                else:
                    n = len(sents)
                    out.append(" ".join(p for p in decoded_flat[cursor : cursor + n] if p).strip())
                    cursor += n
            return out
        finally:
            del translator

    def _translate_single_hop(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        pkg_dir = self._find_package_dir(source_lang, target_lang)
        if pkg_dir is not None and (pkg_dir / "model").exists():
            return self._translate_direct_ct2(pkg_dir, texts, on_progress)

        import os  # noqa: PLC0415

        if self.packages_dir is not None and self.packages_dir.exists():
            os.environ["ARGOS_PACKAGES_DIR"] = str(self.packages_dir)

        from argostranslate import translate as argos_translate  # noqa: PLC0415

        out: list[str] = []
        for text in texts:
            out.append(argos_translate.translate(text, source_lang, target_lang) if text.strip() else "")
            if on_progress is not None:
                on_progress(len(out) / len(texts))
        return out

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        src = normalize_iso(source_lang)
        tgt = normalize_iso(target_lang)
        if self._find_package_dir(src, tgt) is not None:
            return self._translate_single_hop(texts, src, tgt, on_progress)

        if (
            src != "en"
            and tgt != "en"
            and self._find_package_dir(src, "en") is not None
            and self._find_package_dir("en", tgt) is not None
        ):
            # Two translations, through English: half of the progress each
            first = second = None
            if on_progress is not None:
                report = on_progress

                def first(fraction: float) -> None:
                    report(fraction / 2)

                def second(fraction: float) -> None:
                    report(0.5 + fraction / 2)

            mid_texts = self._translate_single_hop(texts, src, "en", first)
            return self._translate_single_hop(mid_texts, "en", tgt, second)

        return self._translate_single_hop(texts, src, tgt, on_progress)


class CTranslate2TranslationEngine:
    """CTranslate2-backed translator supporting MADLAD-400, M2M-100, and NLLB-200."""

    _ENTRY_MAP = {
        "madlad": "madlad400-3b-mt",
        "m2m100": "m2m100-418m",
        "nllb": "nllb-200",
    }

    def __init__(
        self,
        backend_name: str,
        models_dir: Path,
        device: str = "cpu",
        compute_type: str = "int8",
    ) -> None:
        if backend_name not in self._ENTRY_MAP:
            raise ValueError(f"Unsupported CTranslate2 translation backend: '{backend_name}'")
        self.backend_name = backend_name
        self.models_dir = models_dir
        self.device = device
        self.compute_type = compute_type

    def _model_dir(self) -> Path:
        return self.models_dir / "translation" / self._ENTRY_MAP[self.backend_name]

    def available_pairs(self) -> list[TranslationPair]:
        mdir = self._model_dir()
        if not (mdir.exists() and any(mdir.iterdir())):
            return []
        return [
            TranslationPair(source=s, target=t, pivot=False)
            for s in CORE_MULTILINGUAL_CODES
            for t in CORE_MULTILINGUAL_CODES
            if s != t
        ]

    def supports_pair(self, source_lang: str, target_lang: str) -> bool:
        try:
            s = normalize_iso(source_lang)
            t = normalize_iso(target_lang)
        except ValueError:
            return False
        if s == t:
            return False
        try:
            if self.backend_name == "nllb":
                to_flores200(s)
                to_flores200(t)
            elif self.backend_name == "madlad":
                to_madlad_tag(t)
            else:
                to_m2m100_code(s)
                to_m2m100_code(t)
            return True
        except ValueError:
            return False

    def _find_sp_model(self, model_dir: Path) -> Path:
        for candidate in ("sentencepiece.model", "spiece.model", "sentencepiece.bpe.model"):
            p = model_dir / candidate
            if p.exists():
                return p
        sp_files = list(model_dir.glob("*.model"))
        if sp_files:
            return sp_files[0]
        raise FileNotFoundError(f"No SentencePiece model found under {model_dir}")

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        import ctranslate2  # noqa: PLC0415
        import sentencepiece as spm  # noqa: PLC0415

        model_dir = self._model_dir()
        sp = spm.SentencePieceProcessor()
        sp.Load(str(self._find_sp_model(model_dir)))

        translator = ctranslate2.Translator(
            str(model_dir),
            device=self.device,
            compute_type=self.compute_type,
        )
        try:
            non_empty_indices = [i for i, t in enumerate(texts) if t.strip()]
            results = [""] * len(texts)
            if not non_empty_indices:
                return results

            source_batch: list[list[str]] = []
            target_prefixes: list[list[str]] | None = None

            if self.backend_name == "madlad":
                tag = to_madlad_tag(target_lang)
                for idx in non_empty_indices:
                    tokens = sp.EncodeAsPieces(f"{tag}{texts[idx]}")
                    source_batch.append(tokens + ["</s>"])
            elif self.backend_name == "nllb":
                src_code = to_flores200(source_lang)
                tgt_code = to_flores200(target_lang)
                target_prefixes = []
                for idx in non_empty_indices:
                    tokens = sp.EncodeAsPieces(texts[idx])
                    source_batch.append([src_code] + tokens + ["</s>"])
                    target_prefixes.append([tgt_code])
            else:
                tgt_code = f"__{to_m2m100_code(target_lang)}__"
                target_prefixes = []
                for idx in non_empty_indices:
                    tokens = sp.EncodeAsPieces(texts[idx])
                    source_batch.append(tokens + ["</s>"])
                    target_prefixes.append([tgt_code])

            translated = _translate_ct2(translator, source_batch, on_progress, target_prefixes)
            for idx, res in zip(non_empty_indices, translated, strict=True):
                hyp = list(res.hypotheses[0]) if res.hypotheses else []
                if target_prefixes and hyp and hyp[0] == target_prefixes[0][0]:
                    hyp = hyp[1:]
                results[idx] = sp.DecodePieces(hyp).strip()
            return results
        finally:
            del translator


class TranslateGemmaEngine:
    """Conditional Gemma-licensed translation adapter (lazy transformers + torch)."""

    backend_name = "translategemma"
    MODEL_ID = "translategemma-4b"

    def __init__(self, models_dir: Path, device: str = "cpu", offline: bool = True) -> None:
        self.models_dir = models_dir
        self.device = device
        self.offline = offline

    def _model_source(self) -> str:
        local_dir = self.models_dir / "translation" / self.MODEL_ID
        if local_dir.exists() and any(local_dir.iterdir()):
            return str(local_dir)
        return "google/translategemma-4b-it"

    def available_pairs(self) -> list[TranslationPair]:
        local_dir = self.models_dir / "translation" / self.MODEL_ID
        if not (local_dir.exists() and any(local_dir.iterdir())):
            return []
        return [
            TranslationPair(source=s, target=t, pivot=False)
            for s in CORE_MULTILINGUAL_CODES
            for t in CORE_MULTILINGUAL_CODES
            if s != t
        ]

    def supports_pair(self, source_lang: str, target_lang: str) -> bool:
        try:
            s = normalize_iso(source_lang)
            t = normalize_iso(target_lang)
            to_language_name(s)
            to_language_name(t)
        except ValueError:
            return False
        return s != t

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        import torch  # noqa: PLC0415
        from transformers import AutoModelForCausalLM, AutoTokenizer  # noqa: PLC0415

        src_name = to_language_name(source_lang)
        tgt_name = to_language_name(target_lang)
        src_path = self._model_source()

        tokenizer = AutoTokenizer.from_pretrained(src_path, local_files_only=self.offline)
        model = AutoModelForCausalLM.from_pretrained(src_path, local_files_only=self.offline)
        model.to(self.device)
        outputs: list[str] = []
        try:
            for text in texts:
                if on_progress is not None and outputs:
                    on_progress(len(outputs) / len(texts))
                if not text.strip():
                    outputs.append("")
                    continue
                prompt = (
                    f"Translate from {src_name} to {tgt_name}. Output only the translation:\n{text}"
                )
                inputs = tokenizer(prompt, return_tensors="pt").to(self.device)
                with torch.no_grad():
                    gen = model.generate(**inputs, max_new_tokens=512)
                prompt_len = inputs["input_ids"].shape[1]
                decoded = tokenizer.decode(gen[0][prompt_len:], skip_special_tokens=True)
                outputs.append(decoded.strip())
            return outputs
        finally:
            del model
            if self.device == "cuda" and torch.cuda.is_available():
                torch.cuda.empty_cache()


def transformers_model_complete(path: Path) -> bool:
    """A transformers snapshot that finished downloading: Hugging Face writes each weights file
    under .cache first and moves it in only once complete, so a cut download has none."""
    return (path / "config.json").is_file() and any(path.glob("*.safetensors"))


class HyMT3TranslationEngine:
    """Tencent Hy-MT3 1.8B (Apache-2.0): a translation LLM run with transformers (lazy) on GPU or CPU.

    Uses the English prompt from the model card and greedy decoding, so the same text always gets the
    same translation. Measured on an RTX 5080: COMET 86-87 against 81-84 for Argos, at ~4 GB of VRAM.
    """

    backend_name = "hymt3"
    MODEL_ID = "hy-mt3-1.8b"
    REPO_ID = "tencent/Hy-MT3-1.8B"
    BATCH_SIZE = 8

    def __init__(self, models_dir: Path, device: str = "cpu", offline: bool = True) -> None:
        self.models_dir = models_dir
        self.device = device
        self.offline = offline

    def _model_dir(self) -> Path:
        return self.models_dir / "translation" / self.MODEL_ID

    def _installed(self) -> bool:
        return transformers_model_complete(self._model_dir())

    def available_pairs(self) -> list[TranslationPair]:
        if not self._installed():
            return []
        return [
            TranslationPair(source=s, target=t, pivot=False)
            for s in CORE_MULTILINGUAL_CODES
            for t in CORE_MULTILINGUAL_CODES
            if s != t
        ]

    def supports_pair(self, source_lang: str, target_lang: str) -> bool:
        try:
            s = normalize_iso(source_lang)
            t = normalize_iso(target_lang)
            to_language_name(s)
            to_language_name(t)
        except ValueError:
            return False
        return s != t

    @staticmethod
    def build_prompt(text: str, target_lang: str) -> str:
        return (
            f"Translate the following text into {to_language_name(target_lang)}. Note that you should "
            f"only output the translated result without any additional explanation:\n\n{text}"
        )

    def translate_texts(
        self,
        texts: list[str],
        source_lang: str,
        target_lang: str,
        on_progress: Callable[[float], None] | None = None,
    ) -> list[str]:
        import os  # noqa: PLC0415

        # transformers would otherwise fetch and compile optimized kernels from the Hub at load time
        os.environ.setdefault("USE_HUB_KERNELS", "NO")
        import torch  # noqa: PLC0415
        from transformers import AutoModelForCausalLM, AutoTokenizer  # noqa: PLC0415

        results = [""] * len(texts)
        todo = [i for i, t in enumerate(texts) if t.strip()]
        if not todo:
            return results

        source = str(self._model_dir()) if self._installed() else self.REPO_ID
        tok = AutoTokenizer.from_pretrained(source, local_files_only=self.offline)
        tok.padding_side = "left"
        if tok.pad_token is None:
            tok.pad_token = tok.eos_token
        dtype = torch.bfloat16 if self.device == "cuda" else torch.float32
        model = AutoModelForCausalLM.from_pretrained(source, dtype=dtype, local_files_only=self.offline)
        model.to(self.device)
        model.eval()
        try:
            for start in range(0, len(todo), self.BATCH_SIZE):
                idxs = todo[start : start + self.BATCH_SIZE]
                prompts = [
                    tok.apply_chat_template(
                        [{"role": "user", "content": self.build_prompt(texts[i], target_lang)}],
                        tokenize=False,
                        add_generation_prompt=True,
                    )
                    for i in idxs
                ]
                enc = tok(prompts, return_tensors="pt", padding=True, add_special_tokens=False).to(self.device)
                longest = max(len(tok(texts[i]).input_ids) for i in idxs)
                with torch.no_grad():
                    # Only these two: transformers 4.x tokenizers also return token_type_ids,
                    # which this model's generate() rejects
                    gen = model.generate(
                        input_ids=enc["input_ids"],
                        attention_mask=enc["attention_mask"],
                        max_new_tokens=min(1024, 2 * longest + 64),
                        do_sample=False,
                        repetition_penalty=1.05,
                        pad_token_id=tok.pad_token_id,
                    )
                for i, row in zip(idxs, gen[:, enc["input_ids"].shape[1] :], strict=True):
                    results[i] = tok.decode(row, skip_special_tokens=True).strip()
                if on_progress is not None:
                    on_progress((start + len(idxs)) / len(todo))
            return results
        finally:
            del model
            if self.device == "cuda" and torch.cuda.is_available():
                torch.cuda.empty_cache()


def create_translation_engine(
    backend: str,
    *,
    models_dir: Path,
    device: str = "cpu",
    compute_type: str = "int8",
    offline: bool = True,
    allow_noncommercial: bool = False,
    argos_packages_dir: Path | None = None,
) -> TranslationEngine:
    """Instantiate the configured translation engine while enforcing commercial license rules."""
    norm = backend.strip().lower()
    if norm == "fake":
        return FakeTranslationEngine()
    if norm == "fake_fail":
        return FakeTranslationEngine(fail_mode=True)

    from app.models.manager import REGISTRY_PATH, load_registry  # noqa: PLC0415

    registry = load_registry(REGISTRY_PATH)
    entry = registry.by_alias("translation", norm)
    if entry is not None and entry.commercial_use == "false" and not allow_noncommercial:
        raise AppError(
            code="NONCOMMERCIAL_MODEL_BLOCKED",
            message=(
                f"Translation model '{entry.id}' ({entry.license}) is non-commercial and blocked "
                "while ALLOW_NONCOMMERCIAL_MODELS=false."
            ),
            status_code=400,
            details={"model_id": entry.id, "license": entry.license},
        )

    if norm == "argos":
        default_dir = argos_packages_dir or (models_dir / "translation" / "argos-opus")
        return ArgosTranslationEngine(packages_dir=default_dir)
    if norm in {"madlad", "m2m100", "nllb"}:
        return CTranslate2TranslationEngine(
            backend_name=norm,
            models_dir=models_dir,
            device=device,
            compute_type=compute_type,
        )
    if norm == "hymt3":
        return HyMT3TranslationEngine(models_dir=models_dir, device=device, offline=offline)
    if norm == "translategemma":
        return TranslateGemmaEngine(
            models_dir=models_dir,
            device=device,
            offline=offline,
        )
    raise AppError(
        code="VALIDATION_ERROR",
        message=f"Unsupported translator backend '{backend}'.",
        status_code=400,
    )
