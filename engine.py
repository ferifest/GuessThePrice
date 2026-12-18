import json, re, secrets
from random import SystemRandom
from pathlib import Path
from catalog import cutoff, CURRENCIES, MAX_PRICE
from store import ROOT, now

PRICE=re.compile(r'(?:[0-9]{1,12}|[0-9]{1,3}(?P<sep>[ ,._\u00a0\u202f])[0-9]{3}(?:(?P=sep)[0-9]{3}){0,2})\Z')
MEDIA=re.compile(r'[a-f0-9]{64}\.webp\Z')
TOKEN=lambda: secrets.token_urlsafe(24)

class Rule(ValueError): pass

def amount(v):
    v=str(v).strip()
    if not PRICE.fullmatch(v): raise Rule('Введите целую цену: например, 7 500 000.')
    n=int(re.sub(r'[^0-9]','',v))
    if not 1<=n<=MAX_PRICE: raise Rule('Цена должна быть от 1 до 100 млрд.')
    return n

def photos(p):
    return [f for f in p['photos'] if MEDIA.fullmatch(f) and (ROOT/'media'/f).is_file()]

def pool(c,d,scope='all',region='',currency=''):
    if d not in CURRENCIES or scope not in ('all','metro','no-moscow'): raise Rule('Недопустимый каталог или фильтр.')
    sql='SELECT * FROM listings WHERE active=1 AND checked>=? AND direction=?'; vals=[cutoff(),d]
    if d=='ru':
        if scope=='metro': sql+=" AND region_code IN ('RU-MOW','RU-MOS')"
        if scope=='no-moscow': sql+=" AND region_code!='RU-MOW'"
        if region: sql+=' AND region_code=?'; vals.append(region)
    if currency:
        if currency not in CURRENCIES[d]: raise Rule('Недопустимая валюта.')
        sql+=' AND currency=?'; vals.append(currency)
    return [r for r in c.execute(sql,vals) if photos(json.loads(r['payload']))]

def score(guess,price,prior=0,level=1):
    delta=guess-price; error=abs(delta)*100/price
    streak=prior+1 if abs(delta)*20<=price else 0
    base=max(0,1000-(1000*abs(delta)+price-1)//price)
    return (base*level+min(4,max(0,streak-1))*25,error,delta,streak)

def get_round(c,s):
    return c.execute('SELECT * FROM rounds WHERE session=? ORDER BY seq DESC LIMIT 1',(s['id'],)).fetchone()

def reveal(c,s,r):
    if r['status']!='open': return
    for g in c.execute('SELECT * FROM viewer_guesses WHERE round=?',(r['id'],)).fetchall():
        previous=c.execute('''SELECT COALESCE(sc.streak,0) streak FROM rounds rp LEFT JOIN scores sc ON sc.round=rp.id AND sc.actor=? WHERE rp.session=? AND rp.seq=? AND rp.status='revealed' ''',(g['actor'],s['id'],r['seq']-1)).fetchone()
        p=score(g['amount'],r['price'],previous['streak'] if previous else 0)
        c.execute('INSERT INTO scores VALUES(?,?,?,?,?,?)',(r['id'],g['actor'],*p))
    c.execute("UPDATE rounds SET status='revealed' WHERE id=?",(r['id'],))

def next_round(c,s):
    old=get_round(c,s)
    if old and old['status']=='open': raise Rule('Текущий раунд ещё не завершён.')
    seq=1 if old is None else old['seq']+int(old['status']!='void')
    if seq>s['target']:
        c.execute("UPDATE sessions SET state='finished' WHERE id=?",(s['id'],)); return
    used={r['listing'] for r in c.execute('SELECT listing FROM rounds WHERE session=?',(s['id'],))}
    if old and old['status']=='void':
        c.execute('UPDATE rounds SET seq=? WHERE id=?',(-len(used),old['id']))
    for key in json.loads(s['pool']):
        if key in used: continue
        a=c.execute('SELECT * FROM listings WHERE id=? AND active=1 AND checked>=? AND direction=? AND currency=?',(key,cutoff(),s['direction'],s['currency'])).fetchone()
        if not a: continue
        p=json.loads(a['payload']); p['photos']=photos(p)
        if not p['photos']: continue
        t=now()
        c.execute('INSERT INTO rounds VALUES(?,?,?,?,?,?,?,?,?)',(TOKEN(),s['id'],seq,key,json.dumps(p,ensure_ascii=False),a['price'],t,t+s['duration']*1000 if s['duration'] else 0,'open'))
        return
    c.execute("UPDATE sessions SET state='finished' WHERE id=?",(s['id'],))

def start(c,owner,channel,o):
    mode=o.get('mode','solo'); direction=o.get('direction'); currency=o.get('currency'); n=o.get('rounds'); duration=o.get('duration',30) if mode=='twitch' else 0
    cmd=o.get('command','!цена') if mode=='twitch' else '!цена'; layout=o.get('layout','wide') if mode=='twitch' else 'wide'
    if mode not in ('solo','twitch') or not isinstance(direction,str) or not isinstance(currency,str) or not currency or type(n) is not int or not 1<=n<=10: raise Rule('Выберите валюту и от 1 до 10 раундов.')
    if not isinstance(o.get('region',''),str) or not isinstance(o.get('scope','all'),str): raise Rule('Некорректный фильтр.')
    if mode=='twitch' and (not channel or type(duration) is not int or not 10<=duration<=300 or not isinstance(cmd,str) or not re.fullmatch(r'![\w]{1,24}',cmd) or layout not in ('wide','compact','minimal')): raise Rule('Проверьте подключение и настройки Twitch.')
    existing=c.execute("SELECT id FROM sessions WHERE state='active' AND ((mode='twitch' AND channel=? AND ?='twitch') OR (owner=? AND mode='solo' AND direction=? AND ?='solo'))",(channel,mode,owner,direction,mode)).fetchone()
    if existing: return existing['id']
    a=pool(c,direction,o.get('scope','all'),o.get('region',''),currency)
    if len(a)<n: raise Rule(f'Для этих настроек доступно объектов: {len(a)}. Уменьшите число раундов или измените фильтр.')
    keys=[r['id'] for r in a]; SystemRandom().shuffle(keys)
    sid=TOKEN()
    c.execute('INSERT INTO sessions VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',(sid,owner,direction,currency,mode,channel,json.dumps(keys),n,duration,cmd.lower(),layout,TOKEN() if mode=='twitch' else None,'active',now()))
    return sid

def tick(c,s):
    r=get_round(c,s)
    if s['state']=='active' and r and r['status']=='open' and r['deadline'] and now()>=r['deadline']: reveal(c,s,r)

def submit(c,s,r,actor,nick,n,received=None):
    t=now(); received=t if received is None else received
    if s['state']!='active' or not r or r['status']!='open' or received<r['started'] or (r['deadline'] and max(t,received)>=r['deadline']): return False
    ok=c.execute('INSERT OR IGNORE INTO viewer_guesses VALUES(?,?,?,?,?)',(r['id'],actor,nick,n,t)).rowcount==1
    if ok and s['mode']=='solo': reveal(c,s,r)
    return ok

def leaders(c,channel):
    total=c.execute("SELECT COUNT(*) FROM rounds r JOIN sessions s ON s.id=r.session WHERE s.channel=? AND r.status='revealed'",(channel,)).fetchone()[0]
    return [dict(r,rank=i,channel_rounds=total) for i,r in enumerate(c.execute('SELECT v.nick,l.points,l.answers,l.accuracy,l.best,l.streak FROM leaderboards l JOIN viewers v ON v.id=substr(l.actor,3) WHERE l.channel=? ORDER BY l.points DESC,l.accuracy DESC,v.nick COLLATE NOCASE,l.actor',(channel,)),1)]
