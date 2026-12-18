import json, logging, os, random, re, socket, ssl, threading, time
from urllib.parse import urlencode
from urllib.request import Request, urlopen
from urllib.error import HTTPError
from store import db, now
import engine as g

CLIENT=os.getenv('TWITCH_CLIENT_ID',''); SECRET=os.getenv('TWITCH_CLIENT_SECRET','')
ORIGIN=os.getenv('GTP_ORIGIN','http://localhost:8000').rstrip('/')
REDIRECT=ORIGIN+'/twitch/callback'
SCOPES='chat:read chat:edit'
STATUS={}; THREADS={}; LOCK=threading.Lock(); ACK=os.getenv('GTP_CHAT_ACK','1')=='1'
LOGIN=re.compile(r'[a-z0-9_]{1,25}\Z'); USERID=re.compile(r'[0-9]{1,30}\Z')

def configured(): return bool(CLIENT and SECRET)

def request(url, data=None, token=None, twitch=False):
    h={}
    if token: h['Authorization']=('OAuth ' if 'id.twitch.tv' in url else 'Bearer ')+token
    if twitch: h['Client-Id']=CLIENT
    r=Request(url,data=urlencode(data).encode() if data is not None else None,headers=h)
    with urlopen(r,timeout=10) as res: return json.load(res)

def exchange(code):
    t=request('https://id.twitch.tv/oauth2/token',dict(client_id=CLIENT,client_secret=SECRET,code=code,grant_type='authorization_code',redirect_uri=REDIRECT))
    u=request('https://api.twitch.tv/helix/users',token=t['access_token'],twitch=True)['data'][0]
    if not USERID.fullmatch(u['id']) or not LOGIN.fullmatch(u['login']): raise ValueError('Bad Twitch identity')
    return u,t

def receive(channel,uid,nick,message,received):
    if not USERID.fullmatch(uid) or uid==channel: return False
    with db(True) as c:
        s=c.execute("SELECT * FROM sessions WHERE channel=? AND mode='twitch' AND state='active'",(channel,)).fetchone()
        if not s: return False
        r=g.get_round(c,s)
        cmd,sep,raw=message.strip().partition(' ')
        if not sep or cmd.lower()!=s['command']: return False
        try: n=g.amount(raw)
        except g.Rule: return False
        if not g.submit(c,s,r,'v:'+uid,nick,n,received): return False
        c.execute('INSERT INTO viewers VALUES(?,?) ON CONFLICT(id) DO UPDATE SET nick=excluded.nick',(uid,nick))
        return True

def parse(line):
    if not line.startswith('@'): return {},'',line
    tags,_,rest=line[1:].partition(' ')
    fields=dict(tag.split('=',1) for tag in tags.split(';') if '=' in tag)
    head, marker,msg=rest.partition(' :')
    parts=head.split()
    return fields,parts[2] if marker and len(parts)==3 and parts[1]=='PRIVMSG' else '',msg

def account(id):
    with db() as c: return c.execute('SELECT * FROM twitch_accounts WHERE id=? AND enabled=1',(id,)).fetchone()

def refresh(a):
    r=request('https://id.twitch.tv/oauth2/token',dict(client_id=CLIENT,client_secret=SECRET,grant_type='refresh_token',refresh_token=a['refresh']))
    with db(True) as c:
        c.execute('UPDATE twitch_accounts SET access=?,refresh=? WHERE id=? AND refresh=? AND enabled=1',(r['access_token'],r['refresh_token'],a['id'],a['refresh']))
    return account(a['id'])

def validate(a):
    v=request('https://id.twitch.tv/oauth2/validate',token=a['access'])
    if v['client_id']!=CLIENT or v['user_id']!=a['id'] or not set(SCOPES.split())<=set(v.get('scopes') or []): raise PermissionError
    return v

def connect(a):
    channel=a['id']; login=a['login']; last_ack=0; last_check=time.monotonic(); joined=False
    context=ssl.create_default_context()
    with socket.create_connection(('irc.chat.twitch.tv',6697),timeout=10) as raw, context.wrap_socket(raw,server_hostname='irc.chat.twitch.tv') as sock:
        sock.settimeout(2)
        def send(s): sock.sendall((s+'\r\n').encode())
        send('CAP REQ :twitch.tv/tags twitch.tv/commands'); send('PASS oauth:'+a['access']); send('NICK '+login); send('JOIN #'+login)
        buf=b''; last_rx=last_check; begin=last_check
        while True:
            if not joined and time.monotonic()-begin>15: raise ConnectionError
            current=account(channel)
            if not current or current['access']!=a['access']: return
            if time.monotonic()-last_rx>360: raise ConnectionError
            if time.monotonic()-last_check>=3600:
                validate(a); last_check=time.monotonic()
            try: chunk=sock.recv(16384)
            except socket.timeout: continue
            if not chunk: return
            last_rx=time.monotonic(); buf+=chunk
            if len(buf)>131072: raise ConnectionError
            while b'\r\n' in buf:
                line,buf=buf.split(b'\r\n',1); line=line.decode('utf8','replace')
                if line.startswith('PING '): send('PONG '+line[5:]); continue
                if ' RECONNECT' in line: return
                if 'Login authentication failed' in line or 'Improperly formatted auth' in line: raise PermissionError
                if f' 366 {login} #{login} ' in line or line.startswith(f':{login}!{login}@{login}.tmi.twitch.tv JOIN #{login}'):
                    joined=True; STATUS[channel]='connected'
                fields,to,msg=parse(line)
                if to!='#'+login: continue
                uid=fields.get('user-id',''); nick=fields.get('display-name','')
                if not nick or not re.fullmatch(r'[\w]{1,45}',nick): nick=line.split(' :',1)[-1].split('!',1)[0][:40]
                try: when=int(fields.get('tmi-sent-ts',''))
                except ValueError: continue
                if receive(channel,uid,nick,msg,when) and ACK and time.monotonic()-last_ack>=12:
                    send(f'PRIVMSG #{login} :{nick}, твоя цена принята!'); last_ack=time.monotonic()

def worker(channel):
    delay=1
    while (a:=account(channel)):
        STATUS[channel]='connecting'; started=time.monotonic()
        try:
            try: v=validate(a)
            except HTTPError as e:
                if e.code!=401: raise
                a=refresh(a); v=validate(a) if a else None
            if v and v['expires_in']<120: a=refresh(a)
            if a: connect(a)
        except HTTPError as e:
            if e.code in (400,401,403): STATUS[channel]='reauth'; return
        except PermissionError: STATUS[channel]='reauth'; return
        except Exception as e: logging.warning('Twitch connection: %s',type(e).__name__)
        if time.monotonic()-started>45: delay=1
        STATUS[channel]='reconnecting'; time.sleep(delay+random.random()); delay=min(45,delay*2)
    STATUS[channel]='disconnected'

def ensure(id):
    if not configured(): return
    with LOCK:
        if id not in THREADS or not THREADS[id].is_alive():
            t=threading.Thread(target=worker,args=(id,),daemon=True); THREADS[id]=t; t.start()

def service():
    while True:
        try:
            with db() as c:
                accounts=[r['id'] for r in c.execute('SELECT id FROM twitch_accounts WHERE enabled=1')]
                due=[r['id'] for r in c.execute("SELECT DISTINCT s.id FROM sessions s JOIN rounds r ON r.session=s.id WHERE s.state='active' AND r.status='open' AND r.deadline BETWEEN 1 AND ?",(now(),))]
            for a in accounts:
                if STATUS.get(a)!='reauth': ensure(a)
            if due:
                with db(True) as c:
                    for id in due:
                        g.tick(c,c.execute('SELECT * FROM sessions WHERE id=?',(id,)).fetchone())
        except Exception as e: logging.warning('Background service: %s',type(e).__name__)
        time.sleep(1)

def boot(): threading.Thread(target=service,daemon=True).start()
