from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel, ConfigDict, Field

from services.account_service import account_service


class FireflyCredentials(BaseModel):
    model_config = ConfigDict(str_strip_whitespace=True, extra="forbid")
    source_type: Literal["adobe_firefly"] = "adobe_firefly"
    access_token: str = Field(min_length=1)
    x_arp_session_id: str = Field(min_length=1)
    client_id: str = ""
    project_id: str = ""


class AccountCreateRequest(BaseModel):
    accounts: list[FireflyCredentials] = Field(min_length=1)


class AccountDeleteRequest(BaseModel):
    ids: list[str] = Field(min_length=1)


def create_router() -> APIRouter:
    router = APIRouter()

    @router.get("/accounts")
    def get_accounts():
        return {"items": account_service.list_accounts()}

    @router.post("/accounts")
    def create_accounts(body: AccountCreateRequest):
        account_service.add_account_items([item.model_dump() for item in body.accounts])
        return get_accounts()

    @router.delete("/accounts")
    def delete_accounts(body: AccountDeleteRequest):
        account_service.delete_accounts(body.ids)
        return get_accounts()

    return router
