"""Calendars and their events (app/services/calendar_service.py). The address
of a calendar never comes here: Electron fetches it and sends the feed (PUT
/{id}/feed) or why it failed (POST /{id}/failure)."""
from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Query

from app.api.dependencies import get_calendar_service
from app.api.schemas import (
    CalendarCreateRequest, CalendarEventResponse, CalendarFailureRequest, CalendarFeedRequest, CalendarRenameRequest,
    CalendarResponse,
)
from app.services.calendar_service import CalendarNotFound, CalendarRefused, CalendarService

router = APIRouter(prefix="/calendars", tags=["calendars"])

_NOT_FOUND = {404: {"description": "No such calendar"}}


class _Calls:
    """Maps the service's exceptions to answers."""

    def __enter__(self):
        return self

    def __exit__(self, kind, exc, _tb):
        if isinstance(exc, CalendarNotFound):
            raise HTTPException(status_code=404, detail="No such calendar")
        if isinstance(exc, CalendarRefused):
            raise HTTPException(status_code=409 if exc.kind == "kind" else 422, detail=str(exc))
        return False


@router.get("", response_model=list[CalendarResponse])
def list_calendars(service: CalendarService = Depends(get_calendar_service)):
    return service.all()


@router.post("", response_model=CalendarResponse, responses={422: {"description": "Not a calendar"}})
def add_calendar(body: CalendarCreateRequest, service: CalendarService = Depends(get_calendar_service)):
    if body.kind == "file" and body.feed is None:
        raise HTTPException(status_code=422, detail="A calendar from a file needs the file's text")
    if body.kind == "url" and body.feed is not None:
        raise HTTPException(status_code=422, detail="The app sends the feed of an address once it is added")
    with _Calls():
        return service.add(body.kind, body.name, body.feed)


def _moment(value: str, field: str) -> datetime:
    try:
        moment = datetime.fromisoformat(value)
    except ValueError:
        moment = None
    if moment is None or moment.tzinfo is None:
        raise HTTPException(status_code=422, detail=f"{field}: an ISO 8601 time with its offset")
    return moment


@router.get("/events", response_model=list[CalendarEventResponse])
def list_events(
    start: str = Query(alias="from", description="ISO 8601 with offset"),
    end: str = Query(alias="to", description="ISO 8601 with offset"),
    service: CalendarService = Depends(get_calendar_service),
):
    """Events of every calendar that overlap [from, to), in order of start."""
    return service.events_between(_moment(start, "from"), _moment(end, "to"))


@router.patch("/{calendar_id}", response_model=CalendarResponse, responses=_NOT_FOUND)
def rename_calendar(calendar_id: str, body: CalendarRenameRequest,
                    service: CalendarService = Depends(get_calendar_service)):
    if not body.name.strip():
        raise HTTPException(status_code=422, detail="A calendar needs a name")
    with _Calls():
        return service.rename(calendar_id, body.name)


@router.delete("/{calendar_id}", status_code=204, responses=_NOT_FOUND)
def remove_calendar(calendar_id: str, service: CalendarService = Depends(get_calendar_service)):
    with _Calls():
        service.remove(calendar_id)


@router.put("/{calendar_id}/feed", response_model=CalendarResponse,
            responses={**_NOT_FOUND, 422: {"description": "Not a calendar; the events stay"}})
def put_feed(calendar_id: str, body: CalendarFeedRequest, service: CalendarService = Depends(get_calendar_service)):
    with _Calls():
        return service.put_feed(calendar_id, body.feed)


@router.post("/{calendar_id}/failure", response_model=CalendarResponse, responses=_NOT_FOUND)
def report_failure(calendar_id: str, body: CalendarFailureRequest,
                   service: CalendarService = Depends(get_calendar_service)):
    with _Calls():
        return service.fail(calendar_id, body.error)


@router.post("/{calendar_id}/refresh", response_model=CalendarResponse,
             responses={**_NOT_FOUND, 409: {"description": "A calendar of an address: the app refreshes it"},
                        422: {"description": "The file is gone or not a calendar"}})
def refresh_calendar(calendar_id: str, service: CalendarService = Depends(get_calendar_service)):
    with _Calls():
        return service.refresh(calendar_id)
