"""Subset locally cached web font faces for the iOS catalogs and starter text."""
import json
from pathlib import Path
import sys
import re
from fontTools import subset
from fontTools.ttLib import TTFont

root = Path(__file__).resolve().parents[1]
source = Path(sys.argv[1])
out = root / 'ios-app/web/fonts'
out.mkdir(parents=True, exist_ok=True)
locales = json.loads((root / 'src/i18n/ui-locales.json').read_text())
text = ''.join((root / f'messages/{locale["code"]}.json').read_text() for locale in locales)
for entry in json.loads((root / 'ios-app/web/starter-manifest.json').read_text()):
    text += (root / f'languages/{entry["language"]}/content/library/{entry["slug"]}/{entry["file"]}').read_text()
glyphs = set(map(ord, text)) | set(range(32, 127)) | set(range(0x370, 0x530))
for old in out.glob('*.woff2'):
    old.unlink()
records = []
css = []
for file in sorted(source.glob('*.woff2')):
    font = TTFont(file)
    family = font['name'].getDebugName(1) or ''
    if not any(name in family for name in ['Noto Sans', 'Literata']):
        continue
    selected = glyphs.intersection(font.getBestCmap())
    if not selected:
        continue
    metadata = {str(key): font['name'].getDebugName(key) for key in [0, 1, 13, 14]}
    options = subset.Options()
    options.recalc_timestamp = False
    options.name_IDs = ['*']
    tool = subset.Subsetter(options=options)
    tool.populate(unicodes=selected)
    tool.subset(font)
    target = file.name
    font.flavor = 'woff2'
    font.save(out / target)
    name = 'Readfox Reader' if 'Literata' in family else re.sub(r'(Noto Sans (?:SC|TC|JP|KR)).*', r'\1', family)
    weight = '100 900' if 'fvar' in font else str(font['OS/2'].usWeightClass)
    ranges = ','.join(f'U+{point:X}' for point in sorted(selected))
    css.append(f'@font-face {{ font-family: "{name}"; src: url("/fonts/{target}") format("woff2"); font-weight: {weight}; font-display: swap; unicode-range: {ranges}; }}')
    records.append({'file': target, 'source': file.name, 'names': metadata, 'codepoints': sorted(selected)})
if not records:
    raise SystemExit('No licensed web font sources found')
(out / 'fonts.css').write_text('\n'.join(css) + '\n')
(out / 'sources.json').write_text(json.dumps({'inputs': ['messages/' + item['code'] + '.json' for item in locales] + ['ios-app/web/starter-manifest.json'], 'faces': records}, ensure_ascii=False, indent=2) + '\n')
print(f'Created {len(records)} font subsets: {sum(file.stat().st_size for file in out.glob("*.woff2"))} bytes')
