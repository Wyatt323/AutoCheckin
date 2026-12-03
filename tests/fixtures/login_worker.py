"""Offline subprocess fixture: never imports Telegram or opens network sockets."""
import base64
import io
import json
import os
import sys
from pathlib import Path
import qrcode
import hashlib
from datetime import datetime, timezone
def save_profile():
    folder = Path(os.environ['AUTOCHECKIN_DATA_DIR'], '.account-profiles')
    folder.mkdir(exist_ok=True)
    target = folder / (hashlib.sha256(sys.argv[1].encode()).hexdigest() + '.json')
    target.write_text(json.dumps({'userId':'123456789', 'dcId':2, 'username':'offline_user', 'displayName':'Offline', 'avatar':None, 'updatedAt':datetime.now(timezone.utc).isoformat()}))
if '--profile-only' in sys.argv[2:]:
    save_profile()
    print(json.dumps({'type':'success'}), flush=True)
    sys.exit(0)
image=io.BytesIO()
qrcode.make('offline-browser-test-only').save(image,format='PNG')
print(json.dumps({'type':'QR','png':base64.b64encode(image.getvalue()).decode(),'expiresAt':'2099-01-01T00:00:00Z'}),flush=True)
if sys.argv[1]=='cancel':
    def code_required(invalid=False):
        print(json.dumps({'type':'code_required','phoneMasked':'+86•••••••••78','delivery':'app','codeLength':5,'invalid':invalid}),flush=True)
    for line in sys.stdin:
        data=json.loads(line)
        if data.get('method')=='phone':
            print(json.dumps({'type':'phone_required'}),flush=True)
        elif data.get('method')=='qr':
            print(json.dumps({'type':'QR','png':base64.b64encode(image.getvalue()).decode(),'expiresAt':'2099-01-01T00:00:00Z'}),flush=True)
        elif 'phone' in data:
            code_required()
        elif 'code' in data:
            if data['code']=='54321':print(json.dumps({'type':'password_required'}),flush=True)
            else:code_required(invalid=True)
        elif 'password' in data:
            if data['password']=='offline-password':
                Path(os.environ['AUTOCHECKIN_DATA_DIR'],sys.argv[1]+'.session').write_text('offline-session-placeholder')
                save_profile()
                print(json.dumps({'type':'success'}),flush=True)
                break
            print(json.dumps({'type':'password_required','invalid':True}),flush=True)
else:
    import time
    time.sleep(1)
    print(json.dumps({'type':'password_required'}),flush=True)
    for line in sys.stdin:
        if json.loads(line)['password']=='offline-password':
            Path(os.environ['AUTOCHECKIN_DATA_DIR'],sys.argv[1]+'.session').write_text('offline-session-placeholder')
            save_profile()
            print(json.dumps({'type':'success'}),flush=True)
            break
        print(json.dumps({'type':'password_required','invalid':True}),flush=True)
