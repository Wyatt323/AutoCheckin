#!/usr/bin/env python3
"""Dedicated, bounded Telegram authorization worker; JSON only."""
from telegram_credentials import resolve_credentials
from outgoing_proxy import telegram_proxy_kwargs, install_network_guard
import asyncio
import base64
import contextlib
import io
import json
import os
import re
import signal
import sys
import threading
import time
from pathlib import Path
from account_profile import save_profile
from storage import read_document, parse_config_text


def emit(kind, **fields):
    print(json.dumps({"type": kind, **fields}, ensure_ascii=False), flush=True)


_reader = None
_transport = None


async def read_input():
    # Keep one reader across method changes and retries. Windows anonymous pipes
    # cannot use connect_read_pipe; a daemon avoids blocking cancellation/exit.
    global _reader, _transport
    if _reader is None:
        _reader = asyncio.StreamReader(limit=4096)
        loop = asyncio.get_running_loop()
        if os.name == 'nt':
            reader = _reader
            def read_stdin():
                try:
                    while True:
                        line = sys.stdin.buffer.readline(4097)
                        if not line:
                            loop.call_soon_threadsafe(reader.feed_eof)
                            return
                        if len(line)>4096:
                            loop.call_soon_threadsafe(reader.set_exception, ValueError('login input too long'))
                            return
                        loop.call_soon_threadsafe(reader.feed_data, line)
                except (OSError, ValueError):
                    with contextlib.suppress(RuntimeError):
                        loop.call_soon_threadsafe(reader.feed_eof)
                except RuntimeError:
                    pass  # The worker is already closing.
            threading.Thread(target=read_stdin, daemon=True).start()
        else:
            protocol = asyncio.StreamReaderProtocol(_reader)
            _transport, _ = await loop.connect_read_pipe(lambda: protocol, sys.stdin)
    line = await asyncio.wait_for(_reader.readline(), 120)
    if not line:
        raise EOFError('login input closed')
    data = json.loads(line)
    if not isinstance(data, dict):
        raise ValueError('invalid login input')
    return data


async def read_password():
    data = await read_input()
    password = data.get("password")
    if not isinstance(password, str) or not 1 <= len(password) <= 256:
        raise ValueError("invalid password")
    return password


async def verify_password(client, password_reader):
    from telethon.errors import PasswordHashInvalidError
    for attempt in range(3):
        emit('password_required', invalid=attempt > 0)
        password = await password_reader()
        try:
            await client.sign_in(password=password)
            return
        except PasswordHashInvalidError:
            if attempt == 2:
                raise
        finally:
            password = None


async def qr_authorize(client, input_reader, password_reader):
    from telethon.errors import SessionPasswordNeededError
    import qrcode
    for _ in range(6):
        qr = await client.qr_login()
        image = io.BytesIO()
        qrcode.make(qr.url).save(image, format='PNG')
        emit('QR', png=base64.b64encode(image.getvalue()).decode('ascii'), expiresAt=qr.expires.isoformat())
        waiting = asyncio.create_task(qr.wait(timeout=60))
        reading = asyncio.create_task(input_reader())
        password_needed = False
        try:
            while True:
                done, _ = await asyncio.wait([waiting, reading], return_when=asyncio.FIRST_COMPLETED)
                # Authorization wins if a method change arrives at the same time.
                if waiting in done:
                    try:
                        await waiting
                        return None
                    except asyncio.TimeoutError:
                        break
                    except SessionPasswordNeededError:
                        password_needed = True
                        break
                data = await reading
                if data.get('method') == 'phone':
                    return 'phone'
                reading = asyncio.create_task(input_reader())
        finally:
            for task in (waiting, reading):
                task.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await task
        if password_needed:
            await verify_password(client, password_reader)
            return None
    return None


async def phone_authorize(client, input_reader, password_reader):
    from telethon.errors import SessionPasswordNeededError
    phone, code_hash, last_sent, invalid_codes = None, None, -60, 0
    emit('phone_required')
    while True:
        data = await input_reader()
        if data.get('method') == 'qr':
            return 'qr'
        if data.get('method') == 'phone':
            phone, code_hash = None, None
            emit('phone_required')
            continue
        if 'phone' in data and code_hash is None:
            phone = re.sub(r'[\s()-]', '', str(data.get('phone') or ''))
            if not re.fullmatch(r'\+[1-9]\d{6,14}', phone):
                emit('phone_required', reason='phone_invalid')
                continue
            if time.monotonic()-last_sent < 60:
                emit('phone_required', reason='send_cooldown')
                continue
            last_sent = time.monotonic()
            try:
                sent = await client.send_code_request(phone)
            except Exception as error:
                if type(error).__name__ == 'PhoneNumberInvalidError':
                    phone = None
                    emit('phone_required', reason='phone_invalid')
                    continue
                raise
            code_hash = getattr(sent, 'phone_code_hash', None)
            if not code_hash:
                emit('error', reason='code_unsupported')
                return 'failed'
            delivery_type = type(getattr(sent, 'type', None)).__name__
            if delivery_type in ('SentCodeTypeSetUpEmailRequired', 'SentCodeTypeSmsWord', 'SentCodeTypeSmsPhrase', 'SentCodeTypeFirebaseSms'):
                emit('error', reason='code_unsupported')
                return 'failed'
            delivery = {'SentCodeTypeApp':'app', 'SentCodeTypeSms':'sms',
                        'SentCodeTypeCall':'call', 'SentCodeTypeFlashCall':'call',
                        'SentCodeTypeMissedCall':'call'}.get(delivery_type, 'other')
            length = getattr(getattr(sent, 'type', None), 'length', None)
            code_info = {'phoneMasked':phone[:3]+'•'*(len(phone)-5)+phone[-2:], 'delivery':delivery}
            if isinstance(length, int) and 3 <= length <= 10:
                code_info['codeLength'] = length
            emit('code_required', **code_info)
        elif 'code' in data and code_hash is not None:
            code = data.get('code')
            if not isinstance(code, str) or not re.fullmatch(r'[0-9]{3,10}', code):
                emit('code_required', invalid=True, **code_info)
                continue
            try:
                await client.sign_in(phone=phone, code=code, phone_code_hash=code_hash)
                return None
            except SessionPasswordNeededError:
                await verify_password(client, password_reader)
                return None
            except Exception as error:
                if type(error).__name__ in ('PhoneCodeInvalidError', 'PhoneCodeEmptyError'):
                    invalid_codes += 1
                    if invalid_codes < 5:
                        emit('code_required', invalid=True, **code_info)
                        continue
                    emit('error', reason='code_attempts')
                    return 'failed'
                raise
            finally:
                code = None


async def login(account, data_dir, *, client_factory=None, password_reader=read_password,
                input_reader=read_input, profile_only=False, method='qr'):
    from telethon import TelegramClient
    if method not in ('qr', 'phone'):
        raise ValueError('invalid login method')
    if not re.fullmatch(r"[\w.-]+", account) or account in (".", ".."):
        raise ValueError("invalid session")
    config = read_document('config', Path(data_dir) / 'config.json', parser=parse_config_text)
    users = config.get("telegram", {}).get("users", config.get("users", []))
    user = next(u for u in users if (u.get("session") or u.get("name")) == account)
    api_id, api_hash = resolve_credentials(config, user)
    # Telethon creates the SQLite file before login is complete. Cancellation or
    # a failed connection must not turn a new account into a verified session.
    pending = Path(data_dir) / f"{account}.session-pending"
    if not (Path(data_dir) / f"{account}.session").exists():
        pending.touch(mode=0o600)
    client = (client_factory or TelegramClient)(str(Path(data_dir) / account), api_id, api_hash, device_model="AutoCheckin Web", **telegram_proxy_kwargs(user))
    try:
        await asyncio.wait_for(client.connect(), 30)
        if not await client.is_user_authorized():
            pending.touch(mode=0o600)
            if profile_only:
                emit("error")
                return 2
            while method:
                if method == 'phone':
                    method = await phone_authorize(client, input_reader, password_reader)
                else:
                    method = await qr_authorize(client, input_reader, password_reader)
                if method == 'failed':
                    return 2
            if not await client.is_user_authorized():
                emit("error", message="登录超时，请重试")
                return 2
        pending.unlink(missing_ok=True)
        try:
            await save_profile(client, account, data_dir)
        except Exception:
            if profile_only:
                emit("error")
                return 2
            # Authorization remains successful if fetching display data fails.
        emit("success")
        return 0
    finally:
        await asyncio.wait_for(client.disconnect(), 10)


async def main():
    task = asyncio.current_task()
    loop = asyncio.get_running_loop()
    for sig in (signal.SIGTERM, signal.SIGINT):
        try:
            loop.add_signal_handler(sig, task.cancel)
        except NotImplementedError:
            signal.signal(sig, lambda *_: loop.call_soon_threadsafe(task.cancel))
    try:
        install_network_guard()
        return await asyncio.wait_for(login(sys.argv[1], os.environ.get("AUTOCHECKIN_DATA_DIR") or Path(__file__).resolve().parent,
            profile_only='--profile-only' in sys.argv[2:], method='phone' if '--phone' in sys.argv[2:] else 'qr'), 480)
    except asyncio.CancelledError:
        return 0
    except Exception as error:
        # Telegram errors can contain credential/token material: never serialize them.
        reasons = {'PhoneCodeExpiredError':'code_expired', 'PhoneNumberBannedError':'phone_banned',
                   'PhoneNumberUnoccupiedError':'phone_unregistered', 'PhoneNumberFloodError':'phone_flood',
                   'SendCodeUnavailableError':'code_unavailable', 'PasswordHashInvalidError':'password_invalid'}
        seconds = getattr(error, 'seconds', None)
        if isinstance(seconds, (int, float)) and seconds > 0:
            emit('error', reason='flood_wait', waitSeconds=min(int(seconds), 86400))
        else:
            emit('error', reason=reasons.get(type(error).__name__, 'login_failed'))
        return 2
    finally:
        if _transport:
            _transport.close()


if __name__ == "__main__":
    os.umask(0o077)
    sys.exit(asyncio.run(main()))
