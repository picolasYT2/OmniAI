import os
from dataclasses import dataclass, field
from pathlib import Path
from dotenv import load_dotenv

load_dotenv()
ROOT = Path(__file__).resolve().parent.parent

@dataclass
class Settings:
    admin_key: str = field(default_factory=lambda: os.getenv('OMNI_ADMIN_KEY', ''))
    database_url: str = field(default_factory=lambda: os.getenv('DATABASE_URL', ''))
    data_dir: str = field(default_factory=lambda: os.getenv('DATA_DIR', str(ROOT / 'data')))
    timeout: float = field(default_factory=lambda: float(os.getenv('REQUEST_TIMEOUT', '180')))
    max_concurrent: int = field(default_factory=lambda: int(os.getenv('MAX_CONCURRENT', '4')))
    cors_origins: list = field(default_factory=lambda: [x.strip() for x in os.getenv('CORS_ORIGINS','').split(',') if x.strip()])
