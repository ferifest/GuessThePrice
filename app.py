import hmac, json, os, re, tempfile
from urllib.parse import urlencode
from flask import Flask, abort, jsonify, redirect, request, send_from_directory, session
from store import ROOT, db, init, now
from catalog import CURRENCIES
import engine as g
import twitch as tw


def create_app():
    init()
    app=Flask(__name__)
    key=os.getenv('GTP_SECRET','')
    if not key:
        path=ROOT/'cookie.key'
        if not path.exists():
            fd,tmp=tempfile.mkstemp(dir=ROOT)
            with os.fdopen(fd,'w') as f: f.write(g.TOKEN()+g.TOKEN())
            try: os.link(tmp,path)
            except FileExistsError: pass
            finally: os.unlink(tmp)
        key=path.read_text()
    app.config.update(SECRET_KEY=key,SESSION_COOKIE_HTTPONLY=True,SESSION_COOKIE_SECURE=tw.ORIGIN.startswith('https://'),SESSION_COOKIE_SAMESITE='Lax',PERMANENT_SESSION_LIFETIME=60*60*24*365,MAX_CONTENT_LENGTH=16384)

    @app.before_request
    def protect():
        if request.method=='POST':
            if not session.get('csrf') or not hmac.compare_digest(request.headers.get('X-CSRF','').encode(),session['csrf'].encode()): abort(403)

    @app.after_request
    def headers(r):
        r.headers['X-Content-Type-Options']='nosniff'; r.headers['Referrer-Policy']='no-referrer'; r.headers['X-Frame-Options']='DENY'
        r.headers['Content-Security-Policy']="default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'"
        if not request.path.startswith(('/static/','/media/')): r.headers['Cache-Control']='no-store'
        return r

    @app.errorhandler(g.Rule)
    def rule(e): return jsonify(error=str(e)),400

    @app.errorhandler(400)
    @app.errorhandler(403)
    @app.errorhandler(404)
    def http(e):
        if request.path.startswith('/api/'): return jsonify(error={400:'Некорректный запрос.',403:'Нет доступа. Обновите страницу.',404:'Не найдено.'}[e.code]),e.code
        return e

    @app.get('/healthz')
    def healthz():
        return jsonify(status='ok'), 200

    @app.get('/')
    @app.get('/overlay/<token>')
    def index(token=None): return app.send_static_file('index.html')

    @app.get('/media/<name>')
    def media(name):
        if not g.MEDIA.fullmatch(name): abort(404)
        return send_from_directory(ROOT/'media',name,max_age=0)

    def body():
        o=request.get_json(silent=True)
        if not isinstance(o,dict): abort(400)
        return o

    @app.get('/api/bootstrap')
    def boot():
        if not session.get('owner'):
            session.update(owner=g.TOKEN(),csrf=g.TOKEN()); session.permanent=True
        with db() as c:
            acc=c.execute('SELECT id,login FROM twitch_accounts WHERE id=? AND enabled=1',(session.get('channel'),)).fetchone()
            latest={}
            for d in CURRENCIES:
                row=c.execute("SELECT id FROM sessions WHERE owner=? AND mode='solo' AND direction=? AND state='active' ORDER BY created DESC LIMIT 1",(session['owner'],d)).fetchone()
                if row: latest[d]=row['id']
            if acc:
                row=c.execute("SELECT id FROM sessions WHERE channel=? AND mode='twitch' ORDER BY created DESC LIMIT 1",(acc['id'],)).fetchone()
                if row: latest['twitch']=row['id']
        return jsonify(csrf=session['csrf'],account=dict(login=acc['login'],status=tw.STATUS.get(acc['id'],'connecting')) if acc else None,twitch=tw.configured(),active=latest)

    @app.get('/api/catalog')
    def catalog():
        d=request.args.get('direction','ru'); scope=request.args.get('scope','all'); region=request.args.get('region','')
        with db() as c:
            totals={k:len(g.pool(c,k)) for k in CURRENCIES}
            scopes={k:len(g.pool(c,'ru',k)) for k in ('all','metro','no-moscow')}
            a=g.pool(c,d,scope); regions={}; currencies={}
            for r in a:
                p=json.loads(r['payload']); item=regions.setdefault(r['region_code'],{'name':p['region'],'count':0}); item['count']+=1
                if not region or r['region_code']==region or d=='batumi': currencies[r['currency']]=currencies.get(r['currency'],0)+1
        return jsonify(totals=totals,scopes=scopes,regions=regions,currencies=currencies)

    @app.post('/api/start')
    def start():
        o=body(); channel=session.get('channel') if o.get('mode')=='twitch' else None
        with db(True) as c:
            if o.get('mode')=='twitch' and not c.execute('SELECT 1 FROM twitch_accounts WHERE id=? AND enabled=1',(channel,)).fetchone(): abort(403)
            id=g.start(c,session['owner'],channel,o)
            c.execute('INSERT OR REPLACE INTO game_settings VALUES(?,?,?)',(session['owner'],o['direction'],json.dumps(o)))
            s=c.execute('SELECT * FROM sessions WHERE id=?',(id,)).fetchone()
            if s['mode']=='solo' and not g.get_round(c,s): g.next_round(c,s)
        return jsonify(id=id)

    def permitted(c,id):
        s=c.execute('SELECT * FROM sessions WHERE id=?',(id,)).fetchone()
        if not s or not ((s['mode']=='solo' and s['owner']==session.get('owner')) or (s['mode']=='twitch' and s['channel']==session.get('channel') and c.execute('SELECT 1 FROM twitch_accounts WHERE id=? AND enabled=1',(s['channel'],)).fetchone())): abort(404)
        return s

    def state(c,s,public=False):
        actor='host'; r=g.get_round(c,s)
        stat=c.execute('''SELECT COALESCE(SUM(sc.points),0) points, COALESCE(AVG(MAX(0,100-sc.error)),0) accuracy,COUNT(sc.points) answers, COALESCE(MAX(sc.points),0) best FROM rounds r LEFT JOIN scores sc ON sc.round=r.id AND sc.actor=? WHERE r.session=?''',(actor,s['id'])).fetchone()
        out=dict(direction=s['direction'],currency=s['currency'],target=s['target'],state=s['state'],mode=s['mode'],command=s['command'],layout=s['layout'],server_now=now(),round=None,leaders=g.leaders(c,s['channel']) if s['channel'] else [])
        if not public: out.update(id=s['id'],overlay=s['overlay'],stats=dict(stat))
        if r and r['seq']>0:
            p=json.loads(r['snapshot']); reveal=r['status']=='revealed'; ph=g.photos(p)
            obj={k:p.get(k) for k in ('title','city','region','property_type','rooms','area','living_area','kitchen_area','floor','floors','year')}
            obj.update(photos=['/media/'+name for name in ph],description=p.get('game_description'))
            out['round']=dict(id=r['id'],seq=r['seq'],status=r['status'],deadline=r['deadline'],object=obj,participants=c.execute("SELECT COUNT(*) FROM viewer_guesses WHERE round=? AND actor LIKE 'v:%'",(r['id'],)).fetchone()[0])
            q=out['round']
            if not public:
                row=c.execute('SELECT vg.amount,sc.points,sc.error,sc.delta,sc.streak FROM viewer_guesses vg LEFT JOIN scores sc ON sc.round=vg.round AND sc.actor=vg.actor WHERE vg.round=? AND vg.actor=?',(r['id'],actor)).fetchone()
                q['guess']=dict(row) if row else None
            if reveal:
                obj.update({k:p.get(k) for k in ('source_url','source','description','address','price_m2','published_at','checked_at')}); q['price']=r['price']
                q['recent']=[dict(x) for x in c.execute("SELECT nick,amount FROM viewer_guesses WHERE round=? AND actor LIKE 'v:%' ORDER BY accepted DESC LIMIT 5",(r['id'],))]
            else:
                q['recent']=[{'nick':x[0]} for x in c.execute("SELECT nick FROM viewer_guesses WHERE round=? AND actor LIKE 'v:%' ORDER BY accepted DESC LIMIT 5",(r['id'],))]
        return jsonify(out)

    @app.get('/api/state/<id>')
    def get_state(id):
        with db() as c: return state(c,permitted(c,id))

    @app.get('/api/overlay/<token>')
    def overlay(token):
        with db() as c:
            s=c.execute('SELECT * FROM sessions WHERE overlay=? AND mode=\'twitch\'',(token,)).fetchone()
            if not s: abort(404)
            return state(c,s,True)

    @app.post('/api/state/<id>/<action>')
    def control(id,action):
        o=body()
        with db(True) as c:
            s=permitted(c,id); g.tick(c,s); r=g.get_round(c,s)
            if action=='end': c.execute("UPDATE sessions SET state='aborted' WHERE id=? AND state='active'",(id,))
            elif s['state']!='active': raise g.Rule('Игра завершена.')
            elif action=='guess':
                if not r or o.get('round')!=r['id'] or not g.submit(c,s,r,'host','Стример',g.amount(o.get('amount'))): raise g.Rule('Ответ уже принят или раунд закрыт.')
            elif action=='next':
                if (r and o.get('round')!=r['id']) or (not r and o.get('round')): raise g.Rule('Раунд изменился. Обновите экран.')
                g.next_round(c,s)
            elif action=='skip':
                if not r or o.get('round')!=r['id'] or r['status']!='open': raise g.Rule('Раунд уже закрыт.')
                c.execute("UPDATE rounds SET status='void' WHERE id=?",(r['id'],)); g.next_round(c,s)
            else: abort(404)
            return state(c,permitted(c,id))

    @app.get('/api/history/<direction>')
    def history(direction):
        if direction not in CURRENCIES: abort(404)
        with db() as c:
            args=(session.get('owner'),direction)
            summary=c.execute('''SELECT COUNT(DISTINCT s.id) games,COUNT(sc.points) rounds,COALESCE(SUM(sc.points),0) points,COALESCE(AVG(MAX(0,100-sc.error)),0) accuracy,COALESCE(SUM(sc.error=0),0) exact,COALESCE(MAX(sc.streak),0) streak FROM sessions s JOIN rounds r ON r.session=s.id JOIN scores sc ON sc.round=r.id AND sc.actor='host' WHERE s.owner=? AND s.direction=? AND s.mode='solo' ''',args).fetchone()
            history_sql="SELECT s.id,s.currency,s.created,s.state,COUNT(sc.points) rounds, COALESCE(SUM(sc.points),0) points FROM sessions s JOIN rounds r ON r.session=s.id JOIN scores sc ON sc.round=r.id AND sc.actor='host' WHERE s.owner=? AND s.direction=? AND s.mode='solo' GROUP BY s.id"
            rows=c.execute(history_sql+' ORDER BY s.created DESC LIMIT 30',args).fetchall()
            best=c.execute('SELECT COALESCE(MAX(points),0) FROM ('+history_sql+')',args).fetchone()[0]
            return jsonify(summary=dict(summary,best=best),history=[dict(r) for r in rows])

    @app.get('/twitch/login')
    def login():
        if not tw.configured(): return redirect('/?twitch=unconfigured#twitch')
        session.setdefault('owner',g.TOKEN()); session.setdefault('csrf',g.TOKEN()); session.permanent=True
        nonce=g.TOKEN(); session['oauth']=(nonce,now())
        return redirect('https://id.twitch.tv/oauth2/authorize?'+urlencode(dict(client_id=tw.CLIENT,redirect_uri=tw.REDIRECT,response_type='code',scope=tw.SCOPES,state=nonce)))

    @app.get('/twitch/callback')
    def callback():
        saved=session.pop('oauth',None)
        if not saved or now()-saved[1]>600000 or not hmac.compare_digest(saved[0].encode(),request.args.get('state','').encode()) or not request.args.get('code'):
            return redirect('/?twitch=denied#twitch')
        try:
            u,t=tw.exchange(request.args['code'])
            with db(True) as c: c.execute('INSERT OR REPLACE INTO twitch_accounts VALUES(?,?,?,?,1)',(u['id'],u['login'],t['access_token'],t['refresh_token']))
            session['channel']=u['id']; tw.STATUS[u['id']]='connecting'; tw.ensure(u['id'])
        except Exception as e:
            app.logger.warning('Twitch OAuth: %s',type(e).__name__); return redirect('/?twitch=error#twitch')
        return redirect('/#twitch')

    @app.post('/api/disconnect')
    def disconnect():
        channel=session.pop('channel',None)
        if channel:
            with db(True) as c:
                c.execute("UPDATE twitch_accounts SET enabled=0,access='',refresh='' WHERE id=?",(channel,))
                c.execute("UPDATE sessions SET state='aborted',overlay=NULL WHERE channel=? AND state='active'",(channel,))
        return jsonify(ok=True)
    return app

app=create_app()
if __name__=='__main__':
    tw.boot(); app.run(host='127.0.0.1',port=8000)
