"""Environment-backed backend configuration."""

import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND_ROOT = Path(__file__).resolve().parents[2]
load_dotenv(BACKEND_ROOT / ".env")


class Settings:
    def __init__(self) -> None:
        self.supabase_url = os.getenv("SUPABASE_URL", "").strip()
        self.supabase_publishable_key = os.getenv("SUPABASE_PUBLISHABLE_KEY", "").strip()
        origins = os.getenv("CORS_ORIGINS", "http://localhost:5173")
        self.cors_origins = [origin.strip() for origin in origins.split(",") if origin.strip()]

    def require_supabase(self) -> tuple[str, str]:
        if not self.supabase_url or not self.supabase_publishable_key:
            raise RuntimeError(
                "Backend Supabase is not configured. Set SUPABASE_URL and "
                "SUPABASE_PUBLISHABLE_KEY in backend/.env."
            )
        return self.supabase_url, self.supabase_publishable_key


settings = Settings()
