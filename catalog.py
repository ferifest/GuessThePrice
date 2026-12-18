"""Ingest explicit rights-cleared local bundles. No scraping or remote image proxy."""
import argparse, datetime as dt, hashlib, json, math, os, re, sys
from pathlib import Path
from urllib.parse import urlsplit
from PIL import Image, ImageOps
from store import ROOT, db, init

Image.MAX_IMAGE_PIXELS = 30_000_000
ID = re.compile(r'[a-zA-Z0-9_-]{1,90}\Z')
MAX_PRICE = 100_000_000_000
CURRENCIES = {'ru': {'RUB'}, 'batumi': {'USD','GEL','EUR','RUB'}}
DAYS = int(os.getenv('GTP_CATALOG_MAX_AGE','45'))

def cutoff():
    return (dt.datetime.now(dt.timezone.utc).date()-dt.timedelta(days=DAYS)).isoformat()

def text(o,k,n,required=True):
    v=o.get(k)
    if v is None and not required: return None
    if not isinstance(v,str) or not v.strip() or len(v)>n: raise ValueError(k)
    return v.strip()

def day(o,k,required=True):
    v=text(o,k,10,required)
    if v is None: return None
    d=dt.date.fromisoformat(v)
    if d.isoformat()!=v or d>dt.datetime.now(dt.timezone.utc).date(): raise ValueError(k)
    return v

def ingest(o, direction, asset, c):
    if not isinstance(o,dict): raise ValueError('expected object')
    key, canonical = (text(o,k,90) for k in ('id','canonical_id'))
    if not ID.fullmatch(key) or not ID.fullmatch(canonical): raise ValueError('id / canonical_id')
    country, city, region, code, currency = (text(o,k,150) for k in ('country','city','region','region_code','currency'))
    if direction=='batumi':
        if (country,city,region,code) != ('GE','Батуми','Аджария','GE-AJ'): raise ValueError('География Батуми не подтверждена')
    elif country!='RU' or not re.fullmatch(r'RU-[A-Z0-9]{2,3}',code) or (city=='Москва')!=(code=='RU-MOW'):
        raise ValueError('Некорректная география России')
    if currency not in CURRENCIES[direction]: raise ValueError('currency')
    price=o.get('price')
    if type(price) is not int or not 1<=price<=MAX_PRICE: raise ValueError('price')
    if o.get('status') not in ('active','inactive'): raise ValueError('status')
    checked=day(o,'checked_at'); published=day(o,'published_at',False)
    if published and published>checked: raise ValueError('published_at > checked_at')
    url=text(o,'source_url',2048); parsed=urlsplit(url)
    if parsed.scheme!='https' or not parsed.hostname or parsed.username or parsed.password or parsed.fragment or any(x.isspace() for x in url): raise ValueError('source_url')
    for k in ('geography_evidence','rights_evidence','price_evidence'): text(o,k,1500)
    p={k:text(o,k,n,required) for k,n,required in [('title',160,True),('description',16000,False),('game_description',5000,False),('address',250,False),('property_type',80,True),('source',100,True)]}
    for k in ('rooms','area','living_area','kitchen_area','floor','floors','year'):
        v=o.get(k); mn= -20 if k=='floor' else 0
        if v is not None and (type(v) not in (int,float) or not math.isfinite(v) or not mn<=v<=1_000_000 or (k in ('rooms','floor','floors','year') and type(v) is not int)):
            raise ValueError(k)
        p[k]=v
    p.update(country=country, city=city, region=region, region_code=code, source_url=url, currency=currency, published_at=o.get('published_at'), checked_at=str(checked), price_m2=round(price/p['area'],2) if p['area'] else None, photos=[], rights_evidence=o['rights_evidence'], geography_evidence=o['geography_evidence'], price_evidence=o['price_evidence'])
    photos=o.get('photos')
    if not isinstance(photos,list) or not 1<=len(photos)<=10: raise ValueError('photos: нужно 1–10 оригинальных фото')
    folder=ROOT/'media'; folder.mkdir(exist_ok=True)
    for rel in photos:
        f=(asset/rel).resolve()
        if not f.is_relative_to(asset) or not f.is_file() or f.stat().st_size>30_000_000: raise ValueError('Недоступное фото')
        from io import BytesIO
        b=BytesIO()
        with Image.open(f) as im:
            im=ImageOps.exif_transpose(im).convert('RGB'); im.thumbnail((1700,1700)); im.save(b,'WEBP',quality=86,method=4)
        data=b.getvalue(); name=hashlib.sha256(data).hexdigest()+'.webp'
        if name not in p['photos']:
            (folder/name).write_bytes(data); p['photos'].append(name)
    old=c.execute('SELECT direction FROM listings WHERE id=?',(key,)).fetchone()
    if old and old['direction']!=direction: raise ValueError('ID уже принадлежит другому направлению')
    c.execute('''INSERT INTO listings VALUES(?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET region_code=excluded.region_code,currency=excluded.currency,price=excluded.price,canonical=excluded.canonical,source_url=excluded.source_url,checked=excluded.checked,active=excluded.active,payload=excluded.payload''',(key,direction,code,currency,price,canonical,url,str(checked),int(o['status']=='active'),json.dumps(p,ensure_ascii=False)))

def main():
    a=argparse.ArgumentParser(); a.add_argument('direction',choices=CURRENCIES); a.add_argument('bundle',type=Path); a.add_argument('--assets',type=Path,required=True); a.add_argument('--retire-missing',action='store_true'); opt=a.parse_args()
    init(); bundle=json.loads(opt.bundle.read_text(encoding='utf8')); seen=set()
    if not isinstance(bundle,list): a.error('Ожидался JSON-массив')
    with db(True) as c:
        for i,o in enumerate(bundle,1):
            try:
                if o['id'] in seen: raise ValueError('Дублированный ID в файле')
                ingest(o,opt.direction,opt.assets.resolve(),c); seen.add(o['id'])
            except Exception as e:
                raise SystemExit(f'Строка {i}: {e}. Импорт не сохранён.') from e
        if opt.retire_missing:
            for row in c.execute('SELECT id FROM listings WHERE direction=?',(opt.direction,)).fetchall():
                if row['id'] not in seen: c.execute('UPDATE listings SET active=0 WHERE id=?',(row['id'],))
        n=c.execute('SELECT COUNT(*) FROM listings WHERE direction=? AND active=1 AND checked>=?',(opt.direction,cutoff())).fetchone()[0]
    print(f'Импортировано: {len(seen)}. Активных и своевременно проверенных: {n}.')

if __name__=='__main__': main()
