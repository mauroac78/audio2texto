import re, sys

COLORED_BG = re.compile(r'\bbg-(sky|indigo|emerald|amber|rose)-(4|5|6)00\b')
SIMPLE = {
  'bg-slate-950': 'bg-white dark:bg-slate-950',
  'bg-slate-950/60': 'bg-slate-50 dark:bg-slate-950/60',
  'bg-slate-950/70': 'bg-slate-50 dark:bg-slate-950/70',
  'bg-slate-950/50': 'bg-slate-50 dark:bg-slate-950/50',
  'bg-slate-950/40': 'bg-slate-50 dark:bg-slate-950/40',
  'bg-slate-950/80': 'bg-slate-50 dark:bg-slate-950/80',
  'bg-slate-900': 'bg-white dark:bg-slate-900',
  'bg-slate-900/70': 'bg-white dark:bg-slate-900/70',
  'bg-slate-800': 'bg-slate-100 dark:bg-slate-800',
  'border-slate-800': 'border-slate-200 dark:border-slate-800',
  'border-slate-800/50': 'border-slate-100 dark:border-slate-800/50',
  'border-slate-700': 'border-slate-300 dark:border-slate-700',
  'border-slate-600': 'border-slate-300 dark:border-slate-600',
  'text-slate-100': 'text-slate-900 dark:text-slate-100',
  'text-slate-200': 'text-slate-700 dark:text-slate-200',
  'text-slate-300': 'text-slate-600 dark:text-slate-300',
  'text-slate-400': 'text-slate-500 dark:text-slate-400',
  'placeholder-slate-500': 'placeholder-slate-400 dark:placeholder-slate-500',
  'hover:bg-slate-800': 'hover:bg-slate-100 dark:hover:bg-slate-800',
  'hover:border-slate-500': 'hover:border-indigo-400 dark:hover:border-slate-500',
  'shadow-lg': 'shadow-sm',
  'shadow-2xl': 'shadow-2xl',
  'text-sky-300': 'text-indigo-600 dark:text-indigo-300',
  'text-sky-400': 'text-indigo-600 dark:text-indigo-400',
  'bg-sky-500': 'bg-indigo-500',
  'border-sky-400': 'border-indigo-400',
  'bg-sky-950/30': 'bg-indigo-50 dark:bg-indigo-950/30',
  'accent-sky-500': 'accent-indigo-500',
}
def colored(tok):
  m = re.fullmatch(r'(hover:)?(bg|text|border)-(amber|emerald|rose)-(\d+)(/\d+)?', tok)
  if not m: return None
  hv, kind, c, shade, alpha = m.groups(); hv = hv or ''; shade=int(shade)
  if kind=='bg' and shade>=900:
    light = f'{hv}bg-{c}-100' if hv else f'bg-{c}-50'
  elif kind=='text' and shade<=300:
    light = {100:f'text-{c}-900',200:f'text-{c}-800',300:f'text-{c}-700'}[shade]
    if alpha: light = f'text-{c}-700'
  elif kind=='border' and alpha:
    light = f'{hv}border-{c}-300'
  else:
    return None
  return f'{light} dark:{tok}'

def convert_classes(s):
  toks = s.split(' ')
  primary = bool(COLORED_BG.search(s))
  out=[]
  for t in toks:
    if t.startswith('dark:') or t=='':
      out.append(t); continue
    if t=='text-white' and not primary:
      out.append('text-slate-900 dark:text-white'); continue
    if t=='bg-sky-600':
      out.append('bg-slate-900 dark:bg-indigo-600'); continue
    if t=='hover:bg-sky-500':
      out.append('hover:bg-slate-800 dark:hover:bg-indigo-500'); continue
    if t in SIMPLE: out.append(SIMPLE[t]); continue
    c = colored(t)
    out.append(c if c else t)
  return ' '.join(out)

for path in sys.argv[1:]:
  src=open(path,encoding='utf-8').read()
  src=re.sub(r'className="([^"]*)"', lambda m: 'className="'+convert_classes(m.group(1))+'"', src)
  # string literals inside template classNames
  def tpl(m):
    body=m.group(1)
    body=re.sub(r'"([^"]*)"', lambda q: '"'+convert_classes(q.group(1))+'"', body)
    body=re.sub(r'^([^$]*)', lambda q: convert_classes(q.group(1)), body)
    return 'className={`'+body+'`}'
  src=re.sub(r'className=\{`([^`]*)`\}', tpl, src, flags=re.S)
  open(path,'w',encoding='utf-8').write(src)
