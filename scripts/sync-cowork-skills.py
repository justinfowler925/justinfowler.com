#!/usr/bin/env python3
"""Mirror the Cowork editions Nucleus publishes (company-tools/releases/cowork.json).

Nucleus is canonical for the skills its receipt lists; each is verified against the receipt's
sha256, its folder replaced (so deleted files go too) and its release.json entry updated in place.
Artifacts Nucleus no longer ships (Shine is released by its own repo) are left as they are.
"""
from pathlib import Path
import argparse,hashlib,json,shutil
p=argparse.ArgumentParser();p.add_argument('--nucleus',required=True,type=Path);a=p.parse_args()
root=Path(__file__).resolve().parents[1];dest=root/'assets/cowork-skills'
receipt=json.loads((a.nucleus/'company-tools/releases/cowork.json').read_text())
names=[i['name'] for i in receipt['skills']]
assert names and 'sled-agent' not in names, names
release_path=dest/'release.json'
release=json.loads(release_path.read_text())
artifacts=release['artifacts']
for i in receipt['skills']:
 data=(a.nucleus/i['zip']).read_bytes();assert hashlib.sha256(data).hexdigest()==i['sha256'],i['name']
 shutil.rmtree(dest/i['name'],ignore_errors=True)
 shutil.copytree(a.nucleus/'company-tools/cowork'/i['name'],dest/i['name'])
 (dest/Path(i['zip']).name).write_bytes(data)
 entry={**i,'zip':Path(i['zip']).name}
 at=next((n for n,x in enumerate(artifacts) if x['name']==i['name']),None)
 if at is None: artifacts.append(entry)
 else: artifacts[at]=entry
release_path.write_text(json.dumps(release,indent=2)+'\n')
print(f"Verified and mirrored {len(names)} Cowork editions from Nucleus: {', '.join(names)}; others untouched.")
