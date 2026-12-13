# Imagen solo para la prueba de traductores: la del worker GPU de Audio2text + lo que hace falta para
# correr modelos de lenguaje y medir. No reemplaza ni modifica las imágenes de la app.
FROM audio2text-worker-gpu:latest
USER root
RUN python3.11 -c "import torch; print(torch.__version__)" > /tmp/torch-version.txt \
 && echo "torch==$(cat /tmp/torch-version.txt)" > /tmp/constraints.txt \
 && python3.11 -m pip install --no-cache-dir --only-binary=:all: -c /tmp/constraints.txt \
      "transformers>=4.57" accelerate bitsandbytes sacrebleu pandas scipy protobuf \
      pytorch-lightning jsonargparse entmax \
 && python3.11 -m pip install --no-cache-dir --no-deps unbabel-comet \
 && python3.11 -m pip uninstall -y kernels
