import asyncio
import base64
import contextlib
import datetime
import io
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import types
import unittest
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
class PasswordNeeded(Exception): pass
class InvalidPassword(Exception): pass
class PhoneCodeInvalidError(Exception): pass
class PhoneCodeExpiredError(Exception): pass
sys.modules['telethon'] = types.SimpleNamespace(TelegramClient=None)
sys.modules['telethon.errors'] = types.SimpleNamespace(SessionPasswordNeededError=PasswordNeeded, PasswordHashInvalidError=InvalidPassword)
import login_worker

from network_guard import install_network_guard
install_network_guard()

class Client:
    def __init__(self, *, authorized=False, password=False, timeout=False, connecting=False, qr_pending=False, code_expired=False):
        self.authorized=authorized; self.password=password; self.timeout=timeout; self.connecting=connecting; self.disconnected=False; self.qrs=0; self.attempts=0
        self.qr_pending=qr_pending; self.qr_cancelled=False; self.code_expired=code_expired; self.phones=[]; self.codes=[]
    async def connect(self):
        if self.connecting: await asyncio.sleep(60)
    async def disconnect(self): self.disconnected=True
    async def is_user_authorized(self): return self.authorized
    async def qr_login(self):
        self.qrs += 1
        return types.SimpleNamespace(url='tg://login?token=offline-only', expires=datetime.datetime.now(datetime.timezone.utc), wait=self.wait)
    async def wait(self, timeout):
        if self.qr_pending:
            try: await asyncio.Future()
            finally: self.qr_cancelled=True
        if self.timeout: raise asyncio.TimeoutError()
        if self.password: raise PasswordNeeded()
        self.authorized=True
    async def send_code_request(self, phone):
        self.phones.append(phone)
        return types.SimpleNamespace(phone_code_hash='secret-code-hash',type=type('SentCodeTypeApp',(),{'length':5})())
    async def sign_in(self, password=None, **kwargs):
        if 'code' in kwargs:
            self.codes.append(kwargs)
            if self.code_expired: raise PhoneCodeExpiredError('secret-code-hash')
            if kwargs['code']!='54321': raise PhoneCodeInvalidError()
            if self.password: raise PasswordNeeded()
            self.authorized=True
            return
        self.attempts += 1
        if password != 'correct': raise InvalidPassword()
        self.authorized=True

class Tests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(dir=os.environ.get('TMPDIR'))
        Path(self.tmp.name,'config.json').write_text(json.dumps({'telegram':{'users':[{'session':'offline','api_id':123,'api_hash':'sensitive'}]}}))
    def tearDown(self): self.tmp.cleanup()
    async def run_login(self, client, passwords=None, inputs=None, **options):
        args=[]
        def factory(*a, **kw): args.extend(a); return client
        async def password_reader(): return passwords.pop(0)
        async def input_reader():
            if inputs: return inputs.pop(0)
            await asyncio.Future()
        output=io.StringIO()
        with contextlib.redirect_stdout(output):
            code=await login_worker.login('offline',self.tmp.name,client_factory=factory,password_reader=password_reader,input_reader=input_reader,**options)
        events=[json.loads(line) for line in output.getvalue().splitlines()]
        self.assertEqual(args[:3],[str(Path(self.tmp.name,'offline')),123,'sensitive'])
        self.assertNotIn('sensitive',output.getvalue()); self.assertNotIn('tg://',output.getvalue())
        self.assertNotIn('secret-code-hash',output.getvalue()); self.assertNotIn('+8613812345678',output.getvalue()); self.assertNotIn('54321',output.getvalue())
        self.assertTrue(client.disconnected)
        return code,events
    async def test_qr(self):
        code,events=await self.run_login(Client())
        self.assertEqual(code,0); self.assertEqual([e['type'] for e in events],['QR','success'])
        self.assertTrue(base64.b64decode(events[0]['png']).startswith(b'\x89PNG\r\n\x1a\n'))
    async def test_existing_authorization(self):
        marker = Path(self.tmp.name, 'offline.session-pending')
        marker.touch()
        client=Client(authorized=True); code,events=await self.run_login(client)
        self.assertFalse(marker.exists())
        self.assertEqual(client.qrs,0); self.assertEqual(events,[{'type':'success'}])
    async def test_profile_only_never_starts_authorization(self):
        client = Client()
        with contextlib.redirect_stdout(io.StringIO()):
            code = await login_worker.login('offline', self.tmp.name, client_factory=lambda *a, **k: client, profile_only=True)
        self.assertEqual(code, 2)
        self.assertEqual(client.qrs, 0)
        self.assertTrue(client.disconnected)
    async def test_profile_only_success_creates_cache(self):
        client = Client(authorized=True)
        client.session = types.SimpleNamespace(dc_id=4)
        async def me(): return types.SimpleNamespace(id=987654321, username=None, first_name='Offline', last_name=None)
        async def photo(*args, **kwargs): return None
        client.get_me = me
        client.download_profile_photo = photo
        with contextlib.redirect_stdout(io.StringIO()):
            code = await login_worker.login('offline', self.tmp.name, client_factory=lambda *a, **k: client, profile_only=True)
        self.assertEqual(code, 0)
        self.assertEqual(client.qrs, 0)
        self.assertTrue(client.disconnected)
        profile = json.loads(next(Path(self.tmp.name, '.account-profiles').glob('*.json')).read_text())
        self.assertEqual(profile['userId'], '987654321')
        self.assertEqual(profile['dcId'], 4)
    async def test_password_retry(self):
        client=Client(password=True); code,events=await self.run_login(client,['wrong','correct'])
        self.assertEqual(code,0); self.assertEqual(client.attempts,2)
        self.assertEqual([e['type'] for e in events],['QR','password_required','password_required','success'])
        self.assertTrue(events[2]['invalid'])
    async def test_timeout(self):
        client=Client(timeout=True); code,events=await self.run_login(client)
        self.assertTrue(Path(self.tmp.name, 'offline.session-pending').exists())
        self.assertEqual(code,2); self.assertEqual(client.qrs,6); self.assertEqual(events[-1]['type'],'error')
    async def test_cancel_connect(self):
        client=Client(connecting=True)
        task=asyncio.create_task(login_worker.login('offline',self.tmp.name,client_factory=lambda *a,**k:client))
        await asyncio.sleep(.01); task.cancel()
        with self.assertRaises(asyncio.CancelledError): await task
        self.assertTrue(client.disconnected)
    async def test_password_failure_cleanup(self):
        client=Client(password=True)
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(InvalidPassword): await self.run_login(client,['wrong']*3)
        self.assertTrue(client.disconnected)

    async def test_phone_login_and_code_retry(self):
        client=Client()
        code,events=await self.run_login(client,method='phone',inputs=[{'phone':'+86 138-1234-5678'},{'code':'00000'},{'code':'54321'}])
        self.assertEqual(code,0)
        self.assertEqual(client.phones,['+8613812345678'])
        self.assertEqual(client.qrs,0)
        self.assertEqual([e['type'] for e in events],['phone_required','code_required','code_required','success'])
        self.assertEqual(events[1]['delivery'],'app'); self.assertEqual(events[1]['codeLength'],5)
        self.assertEqual(events[1]['phoneMasked'],'+86•••••••••78')
        self.assertTrue(events[2]['invalid'])
        self.assertEqual(client.codes[-1],{'phone':'+8613812345678','code':'54321','phone_code_hash':'secret-code-hash'})

    async def test_phone_login_requires_two_factor_password(self):
        client=Client(password=True)
        code,events=await self.run_login(client,['wrong','correct'],method='phone',inputs=[{'phone':'+8613812345678'},{'code':'54321'}])
        self.assertEqual(code,0); self.assertEqual(client.attempts,2)
        self.assertEqual([e['type'] for e in events],['phone_required','code_required','password_required','password_required','success'])

    async def test_qr_switches_to_phone_without_reconnecting(self):
        client=Client(qr_pending=True)
        code,events=await self.run_login(client,inputs=[{'method':'phone'},{'phone':'+8613812345678'},{'code':'54321'}])
        self.assertEqual(code,0); self.assertEqual(client.qrs,1)
        self.assertTrue(client.qr_cancelled)
        self.assertEqual([e['type'] for e in events],['QR','phone_required','code_required','success'])

    async def test_phone_switches_to_qr_without_sending_code(self):
        client=Client()
        code,events=await self.run_login(client,method='phone',inputs=[{'method':'qr'}])
        self.assertEqual(code,0); self.assertEqual(client.qrs,1); self.assertEqual(client.phones,[])
        self.assertEqual([e['type'] for e in events],['phone_required','QR','success'])

    async def test_five_wrong_codes_stop_login(self):
        client=Client()
        code,events=await self.run_login(client,method='phone',inputs=[{'phone':'+8613812345678'}]+[{'code':'00000'}]*5)
        self.assertEqual(code,2); self.assertEqual(len(client.codes),5)
        self.assertEqual(events[-1],{'type':'error','reason':'code_attempts'})

    async def test_expired_code_disconnects_without_new_request(self):
        client=Client(code_expired=True)
        with contextlib.redirect_stdout(io.StringIO()):
            with self.assertRaises(PhoneCodeExpiredError):
                await self.run_login(client,method='phone',inputs=[{'phone':'+8613812345678'},{'code':'54321'}])
        self.assertTrue(client.disconnected); self.assertEqual(len(client.phones),1)

    async def test_cancel_phone_input_disconnects(self):
        client=Client()
        async def input_reader():await asyncio.Future()
        with contextlib.redirect_stdout(io.StringIO()):
            task=asyncio.create_task(login_worker.login('offline',self.tmp.name,client_factory=lambda *a,**k:client,method='phone',input_reader=input_reader))
            await asyncio.sleep(.01);task.cancel()
            with self.assertRaises(asyncio.CancelledError):await task
        self.assertTrue(client.disconnected)

    def test_real_worker_stdin_switch_code_and_password_retries(self):
        fixture=Path(__file__).parent/'fixtures'/'phone_login_worker.py'
        for method in ['qr','phone']:
            with self.subTest(method=method):
                commands=([{'method':'phone'}] if method=='qr' else [])+[
                    {'phone':'+8613812345678'},{'code':'00000'},{'code':'54321'},
                    {'password':'wrong'},{'password':'correct'}]
                result=subprocess.run([sys.executable,str(fixture),'offline']+(['--phone'] if method=='phone' else []),
                    input=''.join(json.dumps(command)+'\n' for command in commands),capture_output=True,text=True,encoding='utf-8',timeout=15,
                    env={**os.environ,'AUTOCHECKIN_DATA_DIR':self.tmp.name,'PYTHONIOENCODING':'utf-8'})
                self.assertEqual(result.returncode,0,result.stderr)
                events=[json.loads(line) for line in result.stdout.splitlines()]
                self.assertEqual([event['type'] for event in events],(['QR'] if method=='qr' else [])+[
                    'phone_required','code_required','code_required','password_required','password_required','success'])
                self.assertEqual(result.stderr,'')
                for secret in ['+8613812345678','secret-code-hash','correct','54321']:
                    self.assertNotIn(secret,result.stdout)

    def test_real_worker_expired_code_reports_only_safe_reason(self):
        fixture=Path(__file__).parent/'fixtures'/'phone_login_worker.py'
        result=subprocess.run([sys.executable,str(fixture),'offline','--phone','--expired'],
            input='{"phone":"+8613812345678"}\n{"code":"54321"}\n',capture_output=True,text=True,encoding='utf-8',timeout=15,
            env={**os.environ,'AUTOCHECKIN_DATA_DIR':self.tmp.name,'PYTHONIOENCODING':'utf-8'})
        self.assertEqual(result.returncode,2,result.stderr)
        events=[json.loads(line) for line in result.stdout.splitlines()]
        self.assertEqual(events[-1],{'type':'error','reason':'code_expired'})
        self.assertNotIn('secret-code-hash',result.stdout+result.stderr)

if __name__=='__main__': unittest.main()
