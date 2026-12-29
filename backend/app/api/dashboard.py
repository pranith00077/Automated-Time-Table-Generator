"""Administrator-only dashboard summary endpoint."""

from fastapi import APIRouter

from app.core.auth import AdminSupabase
from app.services.dashboard_summary import get_dashboard_summary

router = APIRouter(prefix="/dashboard", tags=["dashboard"])


@router.get("/summary")
def dashboard_summary(client: AdminSupabase) -> dict:
    return get_dashboard_summary(client)
