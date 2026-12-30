"""FastAPI application entry point."""

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware

from app.api.timetable import router as timetable_router
from app.api.auth import router as auth_router
from app.api.faculty_mappings import router as faculty_mappings_router
from app.api.dashboard import router as dashboard_router
from app.api.laboratory_faculty import router as laboratory_faculty_router
from app.core.config import settings

app = FastAPI(
    title="College Timetable Generator API",
    description="Backend API for the Automated College Timetable Generator.",
    version="0.1.0",
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(timetable_router, prefix="/api")
app.include_router(auth_router, prefix="/api")
app.include_router(faculty_mappings_router, prefix="/api")
app.include_router(dashboard_router, prefix="/api")
app.include_router(laboratory_faculty_router, prefix="/api")


@app.get("/")
async def root() -> dict[str, str]:
    """Return a basic service description."""
    return {
        "message": "College Timetable Generator API",
        "status": "running",
    }


@app.get("/health")
async def health() -> dict[str, str]:
    """Report that the API process is healthy."""
    return {"status": "healthy"}
