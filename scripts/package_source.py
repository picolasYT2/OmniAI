"""Offer the exact application source through /source.zip (AGPL §13)."""
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED
root=Path(__file__).resolve().parent.parent
excluded={'data','session','.git','__pycache__','.pytest_cache','.venv','node_modules','.codex'}
with ZipFile(root/'source.zip','w',ZIP_DEFLATED) as archive:
    for path in sorted(root.rglob('*')):
        rel=path.relative_to(root)
        if path.is_file() and not excluded.intersection(rel.parts) and path.suffix!='.zip' and (not path.name.startswith('.env') or path.name=='.env.example'):
            archive.write(path,rel)
