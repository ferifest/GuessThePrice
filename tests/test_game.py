import datetime as dt, os, threading, time
from pathlib import Path
import pytest
from PIL import Image
from werkzeug.serving import make_server

os.environ['GTP_DATA']=str(Path(__import__('tempfile').mkdtemp(prefix='gtp-test-')))
import app, catalog, engine, store, twitch

@pytest.fixture(autouse=True)
def clean():
    with store.db(True) as c:
        for t in ('scores','viewer_guesses','rounds','sessions','game_settings','listings','twitch_accounts','viewers'):
            c.execute('DELETE FROM '+t)
    twitch.STATUS.clear()

def row(i,city,region,code,country='RU',currency='RUB'):
    return dict(id=f'test{i}',canonical_id=f'canonical{i}',title=f'Тестовый объект {i}',country=country,city=city,region=region,region_code=code,currency=currency,price=7500000,source='Автотест',source_url=f'https://example.invalid/{i}',photos=['fixture.png','fixture2.png'],status='active',checked_at=dt.datetime.now(dt.timezone.utc).date().isoformat(),geography_evidence='Автотест',rights_evidence='Автотест',price_evidence='Автотест',property_type='Квартира',description='Служебная тестовая запись',game_description='Карточка для проверки интерфейса',rooms=2,area=74)

@pytest.fixture
def listings(tmp_path):
    for i,color in enumerate(('blue','red')): Image.new('RGB',(80,60),color).save(tmp_path/('fixture.png' if not i else 'fixture2.png'))
    with store.db(True) as c:
        for o in (row(1,'Москва','Москва','RU-MOW'),row(2,'Химки','Московская область','RU-MOS'),row(3,'Казань','Татарстан','RU-TA')): catalog.ingest(o,'ru',tmp_path,c)
        for i,cur in ((4,'USD'),(5,'GEL')): catalog.ingest(row(i,'Батуми','Аджария','GE-AJ','GE',cur),'batumi',tmp_path,c)
    return tmp_path

@pytest.mark.parametrize('v',[7500000,'7 500 000','7\u202f500\u202f000','7,500,000','7.500.000','7_500_000'])
def test_formats(v): assert engine.amount(v)==7500000

@pytest.mark.parametrize('v',[0,-1,'1e5','3,2','1 00','1 000,000','100000000001','٧٥٠٠','NaN',True])
def test_bad_amounts(v):
    with pytest.raises(engine.Rule): engine.amount(v)

def test_score():
    for prior in range(7):
        points=[engine.score(10000+d,10000,prior)[0] for d in range(0,16000)]
        assert points==sorted(points,reverse=True)
    assert engine.score(100,100,5)==(1100,0,0,6)

def test_groups(listings):
    c=app.app.test_client(); p=c.get('/api/catalog').json
    assert p['totals']=={'ru':3,'batumi':2}; assert p['scopes']=={'all':3,'metro':2,'no-moscow':2}
    p=c.get('/api/catalog?direction=ru&scope=no-moscow').json
    assert set(p['regions'])=={'RU-MOS','RU-TA'}
    p=c.get('/api/catalog?direction=batumi&scope=metro').json
    assert p['currencies']=={'GEL':1,'USD':1}
    with store.db(True) as db:
        with pytest.raises(ValueError): catalog.ingest(row(6,'Тбилиси','Аджария','GE-AJ','GE','USD'),'batumi',listings,db)
        db.execute("UPDATE listings SET checked='2000-01-01' WHERE id='test1'")
    assert c.get('/api/catalog').json['totals']['ru']==2

def client():
    c=app.app.test_client(); tok=c.get('/api/bootstrap').json['csrf']; return c,{'X-CSRF':tok}

SOL=dict(direction='ru',rounds=3,currency='RUB')

def test_solo(listings):
    c,h=client(); path='/api/state/'+c.post('/api/start',json=SOL,headers=h).json['id']
    assert c.post(path+'/next',json={}).status_code==403
    assert app.app.test_client().get(path).status_code==404
    seen=set()
    for _ in range(3):
        q=c.get(path).json['round']; assert 'price' not in q and 'source_url' not in q['object']; seen.add(q['object']['title'])
        action=dict(round=q['id'],amount='7 500 000')
        response=c.post(path+'/guess',json=action,headers=h); assert response.status_code==200, response.json
        q2=response.json['round']; assert q2['price']==7500000 and q2['guess']['points']>=1000
        assert c.post(path+'/guess',json=action,headers=h).status_code==400
        assert c.post(path+'/next',json={'round':q['id']},headers=h).status_code==200
    assert len(seen)==3 and c.get(path).json['state']=='finished'
    assert c.get('/api/history/ru').json['summary']['rounds']==3
    assert c.get('/api/history/batumi').json['summary']['rounds']==0
    assert c.get('/api/bootstrap').json['active']=={}

def test_skip(listings):
    c,h=client(); path='/api/state/'+c.post('/api/start',json={**SOL,'rounds':1},headers=h).json['id']
    r=c.get(path).json['round']; r2=c.post(path+'/skip',json={'round':r['id']},headers=h).json['round']
    assert r2['id']!=r['id'] and r2['seq']==1

def test_twitch(listings,monkeypatch):
    c,h=client()
    monkeypatch.setattr(twitch,'CLIENT','mockclient'); monkeypatch.setattr(twitch,'SECRET','mocksecret'); monkeypatch.setattr(twitch,'ensure',lambda _:None)
    monkeypatch.setattr(twitch,'exchange',lambda _:({'id':'123','login':'ferifest'},{'access_token':'opaque-access','refresh_token':'opaque-refresh'}))
    from urllib.parse import urlsplit,parse_qs
    state=parse_qs(urlsplit(c.get('/twitch/login').location).query)['state'][0]
    assert c.get('/twitch/callback',query_string={'state':state,'code':'test'}).status_code==302
    assert 'opaque-' not in c.get('/api/bootstrap').text
    cfg={**SOL,'mode':'twitch','rounds':1,'duration':20,'command':'!цена','layout':'compact'}
    path='/api/state/'+c.post('/api/start',json=cfg,headers=h).json['id']; x=c.get(path).json
    assert x['round'] is None
    overlay='/api/overlay/'+x['overlay']; anon=app.app.test_client(); assert 'stats' not in anon.get(overlay).json and anon.get(path).status_code==404
    q=c.post(path+'/next',json={},headers=h).json['round']; t=store.now()
    tags,to,msg=twitch.parse('@user-id=456;display-name=viewer :viewer!viewer@tmi PRIVMSG #ferifest :!цена 7 500 000')
    assert to=='#ferifest' and not twitch.receive('123','123','ferifest',msg,t)
    assert not twitch.receive('123',tags['user-id'],'viewer','!цена 1e8',t)
    assert twitch.receive('123',tags['user-id'],'viewer',msg,t)
    assert not twitch.receive('123','456','viewer','!цена 999',t)
    public=anon.get(overlay).json; assert public['round']['participants']==1 and 'amount' not in public['round']['recent'][0] and 'price' not in public['round']
    assert c.post(path+'/guess',json={'round':q['id'],'amount':'7500000'},headers=h).status_code==200
    with store.db(True) as db:
        db.execute('UPDATE rounds SET deadline=? WHERE id=?',(t,q['id']))
    assert not twitch.receive('123','876','late',msg,store.now())
    with store.db(True) as db:
        s=db.execute('SELECT * FROM sessions WHERE id=?',(x['id'],)).fetchone(); engine.tick(db,s); engine.tick(db,s)
        assert db.execute('SELECT COUNT(*) FROM scores').fetchone()[0]==2
    public=anon.get(overlay).json; assert public['round']['price']==7500000 and public['leaders'][0]['points']==1000
    assert c.post(path+'/next',json={'round':q['id']},headers=h).status_code==200
    new=app.create_app().test_client(); assert new.get(overlay).json['leaders'][0]['nick']=='viewer'

def test_browser(listings):
    from playwright.sync_api import sync_playwright,expect
    srv=make_server('127.0.0.1',0,app.app,threaded=True); thread=threading.Thread(target=srv.serve_forever,daemon=True); thread.start()
    url=f'http://127.0.0.1:{srv.server_port}/'
    try:
        with sync_playwright() as p:
            browser=p.chromium.launch(); page=browser.new_page(reduced_motion='reduce'); errors=[]; page.on('pageerror',lambda e:errors.append(str(e)))
            page.goto(url); page.get_by_text('Где играем?').wait_for(); page.get_by_role('button',name='Без Москвы').click(); expect(page.get_by_text('Подходит объектов:')).to_contain_text('2')
            page.get_by_role('button',name='Батуми').click(); expect(page.get_by_text('Подходит объектов:')).to_contain_text('1'); expect(page.get_by_role('button',name='Без Москвы')).to_have_count(0)
            page.get_by_label('Раундов').fill('1'); page.get_by_role('button',name='Начать игру').click(); page.get_by_role('heading',name='Раунд 1 / 1').wait_for();
            page.get_by_role('button',name='Открыть полный экран').click(); page.get_by_role('button',name='Увеличить').click(); page.get_by_role('button',name='Закрыть').click(); page.get_by_role('button',name='Следующее фото').click()
            for size in (320,390,650,768,1024,1440,1920):
                page.set_viewport_size({'width':size,'height':900}); assert page.evaluate('document.documentElement.scrollWidth')<=size, size
            page.get_by_label('Цена,').fill('7 500 000'); page.get_by_role('button',name='Зафиксировать').click(); page.get_by_text('Цена из объявления',exact=True).wait_for(); page.get_by_role('button',name='К итогам').click(); page.get_by_text('Твой результат',exact=True).wait_for();
            for frag,key in [('home','Где играем?'),('stats','Статистика'),('twitch','Twitch Studio')]:
                page.goto(url+'#'+frag); page.get_by_role('heading',name=key).wait_for();
                for size in (320,390,650,768,1024,1440,1920):
                    page.set_viewport_size({'width':size,'height':900}); assert page.evaluate('document.documentElement.scrollWidth')<=size,(frag,size)
            assert not errors,errors
    finally: srv.shutdown()
