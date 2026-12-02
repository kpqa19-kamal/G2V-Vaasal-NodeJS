"""Vaasal — account identity rules shared by every place that creates or edits a user.

E-mail, mobile number (compared as the last 10 digits) and username must each belong to one account.
"""
import re
from typing import Optional

from fastapi import HTTPException
from sqlalchemy.orm import Session

import models

PASSWORD_HELP = "Use at least 8 characters with a letter and a number"


def check_password(pw: str, minimum: int = 8) -> str:
    pw = pw or ""
    if len(pw) < minimum or not re.search(r"[A-Za-z]", pw) or not re.search(r"\d", pw):
        raise HTTPException(status_code=422, detail=PASSWORD_HELP)
    if len(pw) > 128:
        raise HTTPException(status_code=422, detail="Password is too long")
    return pw


def ensure_unique(db: Session, email: Optional[str] = None, phone: Optional[str] = None, username: Optional[str] = None,
                  exclude_id: Optional[int] = None):
    def others(q):
        return q.filter(models.User.id != exclude_id) if exclude_id else q
    if email and others(db.query(models.User).filter(models.User.email == email.strip().lower())).first():
        raise HTTPException(status_code=409, detail="That email address is already registered")
    norm = models.normalize_phone(phone)
    if norm and len(norm) == 10 and others(db.query(models.User).filter(models.User.phone_norm == norm)).first():
        raise HTTPException(status_code=409, detail="That mobile number is already registered")
    if username and others(db.query(models.User).filter(models.User.username == username.strip())).first():
        raise HTTPException(status_code=409, detail="That username is already taken")
