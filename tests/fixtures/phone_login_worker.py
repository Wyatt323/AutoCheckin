"""Exercise the real authorization worker and stdin, without Telegram access."""
import asyncio
import datetime
import sys
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from network_guard import install_network_guard
install_network_guard()
import telethon
import login_worker


class Client:
    def __init__(self, *args, **kwargs):
        self.authorized = False

    async def connect(self): pass
    async def disconnect(self): pass
    async def is_user_authorized(self): return self.authorized

    async def qr_login(self):
        async def wait(timeout): await asyncio.Future()
        return SimpleNamespace(url='tg://login?token=offline', expires=datetime.datetime.now(datetime.timezone.utc), wait=wait)

    async def send_code_request(self, phone):
        assert phone == '+8613812345678'
        return SimpleNamespace(phone_code_hash='secret-code-hash', type=telethon.types.auth.SentCodeTypeApp(length=5))

    async def sign_in(self, **kwargs):
        if 'code' in kwargs:
            assert kwargs['phone_code_hash'] == 'secret-code-hash'
            if '--expired' in sys.argv:
                raise type('PhoneCodeExpiredError', (Exception,), {})('secret-code-hash')
            if kwargs['code'] != '54321':
                raise telethon.errors.PhoneCodeInvalidError(request=None)
            raise telethon.errors.SessionPasswordNeededError(request=None)
        if kwargs['password'] != 'correct':
            raise telethon.errors.PasswordHashInvalidError(request=None)
        self.authorized = True


async def save_profile(*args): pass

telethon.TelegramClient = Client
login_worker.save_profile = save_profile
sys.exit(asyncio.run(login_worker.main()))
