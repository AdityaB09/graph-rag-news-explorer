"""Owner-only eight-digit email challenge; durable global limits, no paid provider."""
import base64
import hmac
import os
import secrets
import time
from email.message import EmailMessage

import requests
from fastapi import HTTPException
from sqlalchemy import text

from .db import engine

def ready():
    return all(os.getenv(k, "").strip() for k in (
        "ANALYST_OTP_RECIPIENT", "GMAIL_OAUTH_CLIENT_ID",
        "GMAIL_OAUTH_CLIENT_SECRET", "GMAIL_OAUTH_REFRESH_TOKEN"))

def deliver(code):
    """Send only to a fixed server-configured owner mailbox over Gmail HTTPS."""
    response = requests.post("https://oauth2.googleapis.com/token", data={
        "client_id": os.environ["GMAIL_OAUTH_CLIENT_ID"],
        "client_secret": os.environ["GMAIL_OAUTH_CLIENT_SECRET"],
        "refresh_token": os.environ["GMAIL_OAUTH_REFRESH_TOKEN"],
        "grant_type": "refresh_token"}, timeout=(5,10), allow_redirects=False)
    response.raise_for_status()
    token = response.json()["access_token"]
    recipient = os.environ["ANALYST_OTP_RECIPIENT"]
    msg = EmailMessage()
    msg["To"] = recipient
    msg["Subject"] = "Graph-RAG: your one-time AI verification code"
    msg.set_content(f"Your verification code is {code}. It expires in 10 minutes. "
                    "Do not share it. Ignore this message if you did not request it.")
    raw = base64.urlsafe_b64encode(msg.as_bytes()).decode()
    response = requests.post("https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
                             headers={"Authorization": "Bearer "+token},
                             json={"raw":raw}, timeout=(5,10), allow_redirects=False)
    response.raise_for_status()

def _tables(conn):
    conn.execute(text("""CREATE TABLE IF NOT EXISTS analyst_otp (
        challenge TEXT PRIMARY KEY, digest TEXT NOT NULL, expires_at BIGINT NOT NULL,
        attempts INTEGER NOT NULL DEFAULT 0, usable BOOLEAN NOT NULL DEFAULT FALSE)"""))
    conn.execute(text("""CREATE TABLE IF NOT EXISTS analyst_otp_mail (
        event_id TEXT PRIMARY KEY, sent_at BIGINT NOT NULL)"""))

def create_challenge(sign):
    if not ready():
        raise HTTPException(503, "Email verification is not configured")
    now = int(time.time())
    challenge = secrets.token_hex(24)
    code = f"{secrets.randbelow(100000000):08d}"
    with engine.begin() as conn:
        _tables(conn)
        conn.execute(text("SELECT pg_advisory_xact_lock(84209136)"))
        conn.execute(text("DELETE FROM analyst_otp WHERE expires_at <= :now"), {"now":now})
        conn.execute(text("DELETE FROM analyst_otp_mail WHERE sent_at <= :cutoff"), {"cutoff":now-30*86400})
        last, daily, monthly = conn.execute(text("""SELECT COALESCE(MAX(sent_at),0),
          COUNT(*) FILTER (WHERE sent_at > :day), COUNT(*) FROM analyst_otp_mail"""),
          {"day":now-86400}).one()
        if now-last < 120 or daily >= 3 or monthly >= 30:
            raise HTTPException(429, "Email limit reached. Try later; no email was sent.")
        # Reserve before network IO; ambiguous delivery failure never triggers automatic resend.
        conn.execute(text("INSERT INTO analyst_otp_mail VALUES (:id,:now)"), {"id":challenge,"now":now})
        conn.execute(text("DELETE FROM analyst_otp"))
        conn.execute(text("INSERT INTO analyst_otp(challenge,digest,expires_at) VALUES (:id,:digest,:expiry)"),
                     {"id":challenge,"digest":sign(challenge+"."+code),"expiry":now+600})
    try:
        deliver(code)
    except Exception:
        # Do not log provider error payloads, credentials, or the code.
        raise HTTPException(503,"Email delivery unavailable. No automatic retry will occur.")
    with engine.begin() as conn:
        conn.execute(text("UPDATE analyst_otp SET usable=TRUE WHERE challenge=:id"), {"id":challenge})
    return {"challenge":challenge,"expires_in":600,"resend_after":120}

def consume(challenge, code, sign):
    if len(challenge)!=48 or len(code)!=8 or not code.isascii() or not code.isdigit():
        return False
    now = int(time.time())
    valid = False
    with engine.begin() as conn:
        _tables(conn)
        row = conn.execute(text("""SELECT digest,expires_at,attempts,usable FROM analyst_otp
          WHERE challenge=:id FOR UPDATE"""), {"id":challenge}).first()
        if row and row.usable and row.expires_at>now and row.attempts<5:
            valid=hmac.compare_digest(row.digest,sign(challenge+"."+code))
            if valid:
                conn.execute(text("DELETE FROM analyst_otp WHERE challenge=:id"), {"id":challenge})
            else:
                conn.execute(text("UPDATE analyst_otp SET attempts=attempts+1 WHERE challenge=:id"), {"id":challenge})
    return valid
