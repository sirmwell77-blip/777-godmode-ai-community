import asyncio, base64, hashlib, json, math, os, secrets, time
from contextlib import asynccontextmanager
from typing import Any
import httpx
import websockets
import psycopg
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool
from cryptography.fernet import Fernet
from fastapi import FastAPI, Header, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field

DB_URL=os.environ["DATABASE_URL"]; APP_ID=os.environ["DERIV_APP_ID"]
APP_ORIGIN=os.environ.get("APP_ORIGIN","https://777-godmode-ai-community.netlify.app").rstrip("/")
API="https://api.derivws.com/trading/v1/options"
PUBLIC_WS="wss://api.derivws.com/trading/v1/options/ws/public"
cipher=Fernet(base64.urlsafe_b64encode(hashlib.sha256(os.environ["TOKEN_ENCRYPTION_KEY"].encode()).digest()))
pool=ConnectionPool(DB_URL,min_size=1,max_size=4,kwargs={"row_factory":dict_row},open=False)
tasks={}; locks={}

def encrypt(v): return cipher.encrypt(v.encode()).decode() if v else None
def decrypt(v): return cipher.decrypt(v.encode()).decode() if v else None
def digest(v): return hashlib.sha256(v.encode()).hexdigest()

def init_db():
    statements = [
      """CREATE TABLE IF NOT EXISTS deriv_auto_accounts(
        account_id TEXT PRIMARY KEY, account_type TEXT NOT NULL CHECK(account_type='demo'),
        currency TEXT NOT NULL,balance NUMERIC NOT NULL DEFAULT 0,access_token_enc TEXT NOT NULL,
        refresh_token_enc TEXT,token_expires_at BIGINT NOT NULL DEFAULT 0,token_hash TEXT NOT NULL,
        engine_key_hash TEXT NOT NULL DEFAULT '',updated_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
      "ALTER TABLE deriv_auto_accounts ADD COLUMN IF NOT EXISTS engine_key_hash TEXT NOT NULL DEFAULT ''",
      """CREATE TABLE IF NOT EXISTS auto_sessions(
        account_id TEXT PRIMARY KEY REFERENCES deriv_auto_accounts(account_id) ON DELETE CASCADE,
        state TEXT NOT NULL,stake NUMERIC NOT NULL,stop_loss NUMERIC NOT NULL,take_profit NUMERIC NOT NULL,
        duration INTEGER NOT NULL,start_balance NUMERIC NOT NULL,realized_pnl NUMERIC NOT NULL DEFAULT 0,
        martingale_enabled BOOLEAN NOT NULL DEFAULT FALSE,martingale_multiplier NUMERIC NOT NULL DEFAULT 1.5,
        martingale_max_steps INTEGER NOT NULL DEFAULT 2,loss_streak INTEGER NOT NULL DEFAULT 0,next_stake NUMERIC NOT NULL DEFAULT 0,
        open_contract_id BIGINT,last_symbol TEXT,last_contract TEXT,last_message TEXT,
        started_at TIMESTAMPTZ NOT NULL DEFAULT now(),updated_at TIMESTAMPTZ NOT NULL DEFAULT now())""",
      "ALTER TABLE auto_sessions ADD COLUMN IF NOT EXISTS martingale_enabled BOOLEAN NOT NULL DEFAULT FALSE",
      "ALTER TABLE auto_sessions ADD COLUMN IF NOT EXISTS martingale_multiplier NUMERIC NOT NULL DEFAULT 1.5",
      "ALTER TABLE auto_sessions ADD COLUMN IF NOT EXISTS martingale_max_steps INTEGER NOT NULL DEFAULT 2",
      "ALTER TABLE auto_sessions ADD COLUMN IF NOT EXISTS loss_streak INTEGER NOT NULL DEFAULT 0",
      "ALTER TABLE auto_sessions ADD COLUMN IF NOT EXISTS next_stake NUMERIC NOT NULL DEFAULT 0",
      """CREATE TABLE IF NOT EXISTS auto_trades(
        id BIGSERIAL PRIMARY KEY,account_id TEXT NOT NULL REFERENCES deriv_auto_accounts(account_id),
        contract_id BIGINT UNIQUE NOT NULL,symbol TEXT NOT NULL,contract_type TEXT NOT NULL,stake NUMERIC NOT NULL,
        payout NUMERIC,profit NUMERIC,status TEXT NOT NULL,created_at TIMESTAMPTZ NOT NULL DEFAULT now(),settled_at TIMESTAMPTZ)"""
    ]
    with pool.connection() as c:
        for statement in statements:
            c.execute(statement)
        c.commit()

def account_row(aid):
    with pool.connection() as c: return c.execute("SELECT * FROM deriv_auto_accounts WHERE account_id=%s",(aid,)).fetchone()
def session_row(aid):
    with pool.connection() as c: return c.execute("SELECT * FROM auto_sessions WHERE account_id=%s",(aid,)).fetchone()
def update_session(aid,**kw):
    allowed={"state","realized_pnl","open_contract_id","last_symbol","last_contract","last_message","loss_streak","next_stake"}
    vals={k:v for k,v in kw.items() if k in allowed}
    if not vals:return
    sql=", ".join(f"{k}=%s" for k in vals)
    with pool.connection() as c:
        c.execute(f"UPDATE auto_sessions SET {sql},updated_at=now() WHERE account_id=%s",(*vals.values(),aid));c.commit()

async def verify_account(token,aid):
    async with httpx.AsyncClient(timeout=15) as client:
        r=await client.get(f"{API}/accounts",headers={"Authorization":f"Bearer {token}","Deriv-App-ID":APP_ID})
    if r.status_code!=200: raise HTTPException(401,"Deriv authorization failed. Reconnect your demo account.")
    acc=next((x for x in r.json().get("data",[]) if str(x.get("account_id"))==aid),None)
    if not acc: raise HTTPException(403,"The supplied token does not own this Deriv account.")
    if acc.get("account_type")!="demo": raise HTTPException(403,"Persistent auto execution is demo-account only.")
    return acc

def require_account(aid,authorization):
    if not authorization or not authorization.startswith("Bearer "):raise HTTPException(401,"Deriv session required.")
    token=authorization[7:].strip(); row=account_row(aid)
    if not row or not secrets.compare_digest(row["engine_key_hash"],digest(token)):raise HTTPException(401,"Reconnect this demo account to the persistent engine.")
    return row

class Connect(BaseModel):
    account_id:str=Field(min_length=3,max_length=32)
    refresh_token:str|None=None
    expires_at:int=0
    scope:str=""
class Start(BaseModel):
    stake:float=Field(ge=0.35);stop_loss:float=Field(gt=0);take_profit:float=Field(gt=0);duration:int=Field(ge=1,le=10)
    martingale_enabled:bool=False
    martingale_multiplier:float=Field(default=1.5,ge=1.1,le=2.0)
    martingale_max_steps:int=Field(default=2,ge=1,le=3)

def ensure_engine(aid):
    if aid not in tasks or tasks[aid].done():tasks[aid]=asyncio.create_task(run_session(aid))

async def recover():
    await asyncio.sleep(1)
    with pool.connection() as c: rows=c.execute("SELECT account_id FROM auto_sessions WHERE state IN ('RUNNING','STOPPING')").fetchall()
    for r in rows:ensure_engine(r["account_id"])

@asynccontextmanager
async def lifespan(app):
    pool.open(wait=True);init_db();asyncio.create_task(recover())
    yield
    for t in tasks.values():t.cancel()
    pool.close()

app=FastAPI(title="777 GODMODE persistent demo engine",lifespan=lifespan)
app.add_middleware(CORSMiddleware,allow_origins=[APP_ORIGIN],allow_credentials=False,allow_methods=["GET","POST","OPTIONS"],allow_headers=["Authorization","Content-Type","X-Deriv-Account"])

@app.get("/healthz")
def health():
    with pool.connection() as c:c.execute("SELECT 1")
    return {"status":"ok","engine":"persistent-demo","live_trading_enabled":False}

@app.post("/api/connect")
async def connect(body:Connect,authorization:str|None=Header(default=None)):
    if not authorization or not authorization.startswith("Bearer "):raise HTTPException(401,"Deriv OAuth access token required.")
    token=authorization[7:].strip(); a=await verify_account(token,body.account_id)
    if "trade" not in body.scope.split(): raise HTTPException(403,"Deriv OAuth token must include the trade scope.")
    engine_key=secrets.token_urlsafe(36)
    with pool.connection() as c:
        c.execute("""INSERT INTO deriv_auto_accounts(account_id,account_type,currency,balance,access_token_enc,refresh_token_enc,token_expires_at,token_hash,engine_key_hash)
        VALUES(%s,'demo',%s,%s,%s,%s,%s,%s,%s) ON CONFLICT(account_id) DO UPDATE SET currency=EXCLUDED.currency,balance=EXCLUDED.balance,
        access_token_enc=EXCLUDED.access_token_enc,refresh_token_enc=EXCLUDED.refresh_token_enc,token_expires_at=EXCLUDED.token_expires_at,
        token_hash=EXCLUDED.token_hash,engine_key_hash=EXCLUDED.engine_key_hash,updated_at=now()""",(body.account_id,str(a.get("currency","USD")),float(a.get("balance",0) or 0),encrypt(token),encrypt(body.refresh_token),body.expires_at,digest(token),digest(engine_key)));c.commit()
    return {"connected":True,"engine_key":engine_key,"account_id":body.account_id,"account_type":"demo","currency":a.get("currency","USD"),"balance":float(a.get("balance",0) or 0)}

@app.post("/api/session/start")
async def start(body:Start,x_deriv_account:str|None=Header(default=None),authorization:str|None=Header(default=None)):
    if not x_deriv_account:raise HTTPException(400,"X-Deriv-Account required.")
    a=require_account(x_deriv_account,authorization)
    try:
        verified=await verify_account(decrypt(a["access_token_enc"]),x_deriv_account)
    except HTTPException:
        raise
    balance=float(verified.get("balance",0) or 0)
    with pool.connection() as c:
        c.execute("UPDATE deriv_auto_accounts SET balance=%s,currency=%s,updated_at=now() WHERE account_id=%s",(balance,str(verified.get("currency",a["currency"])),x_deriv_account))
        old=c.execute("SELECT state,open_contract_id FROM auto_sessions WHERE account_id=%s",(x_deriv_account,)).fetchone()
        if old and old["state"] in ("RUNNING","STOPPING"):raise HTTPException(409,"Session already running.")
        if old and old["open_contract_id"]:
            c.execute("UPDATE auto_sessions SET state='RUNNING',last_message='Resuming monitoring of existing open contract.',updated_at=now() WHERE account_id=%s",(x_deriv_account,))
            c.commit()
            ensure_engine(x_deriv_account)
            return {"state":"RUNNING","message":"Resuming the existing open contract. Original risk limits are preserved."}
        if body.stake>balance:raise HTTPException(400,"Stake exceeds latest Deriv demo balance.")
        if body.stop_loss>balance*5 or body.take_profit>balance*5:raise HTTPException(400,"Session limits exceed safety range.")
        c.execute("""INSERT INTO auto_sessions(account_id,state,stake,stop_loss,take_profit,duration,start_balance,realized_pnl,
        martingale_enabled,martingale_multiplier,martingale_max_steps,loss_streak,next_stake,open_contract_id,last_message)
        VALUES(%s,'RUNNING',%s,%s,%s,%s,%s,0,%s,%s,%s,0,%s,NULL,'Started from dashboard')
        ON CONFLICT(account_id) DO UPDATE SET state='RUNNING',stake=EXCLUDED.stake,stop_loss=EXCLUDED.stop_loss,take_profit=EXCLUDED.take_profit,
        duration=EXCLUDED.duration,start_balance=EXCLUDED.start_balance,realized_pnl=0,martingale_enabled=EXCLUDED.martingale_enabled,
        martingale_multiplier=EXCLUDED.martingale_multiplier,martingale_max_steps=EXCLUDED.martingale_max_steps,
        loss_streak=0,next_stake=EXCLUDED.next_stake,open_contract_id=NULL,last_message='Started from dashboard',started_at=now(),updated_at=now()""",
        (x_deriv_account,body.stake,body.stop_loss,body.take_profit,body.duration,balance,body.martingale_enabled,body.martingale_multiplier,body.martingale_max_steps,body.stake));c.commit()
    ensure_engine(x_deriv_account);return {"state":"RUNNING","message":"Persistent demo session started."}

@app.post("/api/session/stop")
def stop(x_deriv_account:str|None=Header(default=None),authorization:str|None=Header(default=None)):
    if not x_deriv_account:raise HTTPException(400,"X-Deriv-Account required.")
    require_account(x_deriv_account,authorization);s=session_row(x_deriv_account)
    if not s:return {"state":"STOPPED"}
    state="STOPPING" if s["open_contract_id"] else "STOPPED"
    update_session(x_deriv_account,state=state,last_message="Stop requested. No further purchases will be made.")
    if state=="STOPPING": ensure_engine(x_deriv_account)
    return {"state":state,"message":"Any open contract remains monitored until settlement."}

@app.get("/api/session/status")
def status(x_deriv_account:str|None=Header(default=None),authorization:str|None=Header(default=None)):
    if not x_deriv_account:raise HTTPException(400,"X-Deriv-Account required.")
    a=require_account(x_deriv_account,authorization)
    with pool.connection() as c:
        s=c.execute("SELECT * FROM auto_sessions WHERE account_id=%s",(x_deriv_account,)).fetchone()
        trades=c.execute("SELECT contract_id,symbol,contract_type,stake,payout,profit,status,created_at FROM auto_trades WHERE account_id=%s ORDER BY id DESC LIMIT 8",(x_deriv_account,)).fetchall()
    if not s:return {"state":"IDLE","balance":float(a["balance"]),"trades":trades}
    return {"state":s["state"],"stake":float(s["stake"]),"stop_loss":float(s["stop_loss"]),"take_profit":float(s["take_profit"]),
      "start_balance":float(s["start_balance"]),"realized_pnl":float(s["realized_pnl"]),
      "martingale_enabled":bool(s["martingale_enabled"]),"martingale_multiplier":float(s["martingale_multiplier"]),
      "martingale_max_steps":int(s["martingale_max_steps"]),"loss_streak":int(s["loss_streak"]),"next_stake":float(s["next_stake"]),"open_contract_id":s["open_contract_id"],
      "last_symbol":s["last_symbol"],"last_contract":s["last_contract"],"message":s["last_message"],
      "trades":trades,"started_at":s["started_at"].isoformat() if s["started_at"] else None}

def wilson(w,n):
    if not n:return 0
    z=1.96;p=w/n;z2=z*z
    return (p+z2/(2*n)-z*math.sqrt((p*(1-p)+z2/(4*n))/n))/(1+z2/n)
def last_digit(price,pip):
    dec=max(0,min(8,len(f"{pip:.8f}".rstrip("0").split(".")[-1]) if pip<1 else 0))
    return int(f"{price:.{dec}f}"[-1])
def analyse(symbol,prices,pip,duration):
    if len(prices)<500:return None
    ds=[last_digit(x,pip) for x in prices];cut=max(300,int(len(ds)*.8));train,hold=ds[:cut],ds[cut:]
    if len(hold)<100:return None
    top=max(range(10),key=lambda d:train.count(d));tests=[
      ("DIGITMATCH",str(top),lambda d:d==top,.1),("DIGITDIFF",str(top),lambda d:d!=top,.9)]
    for b in range(1,9):
        tests.extend([("DIGITOVER",str(b),lambda d,b=b:d>b,(9-b)/10),("DIGITUNDER",str(b),lambda d,b=b:d<b,b/10)])
    tests.extend([("DIGITEVEN","—",lambda d:d%2==0,.5),("DIGITODD","—",lambda d:d%2==1,.5)])
    ranked=[]
    for typ,bar,fn,base in tests:
        p=(sum(fn(d) for d in train)+1)/(len(train)+2);ranked.append((p-base,typ,bar,fn,base))
    _,typ,bar,fn,base=max(ranked,key=lambda x:x[0]);wins=sum(fn(d) for d in hold);p=wins/len(hold);lo=wilson(wins,len(hold))
    return {"symbol":symbol,"contract":typ,"barrier":bar,"p":p,"lower":lo,"base":base,"duration":duration}

class Socket:
    def __init__(self,ws):self.ws=ws;self.req=100
    async def call(self,payload,timeout=15):
        self.req+=1;rid=self.req;await self.ws.send(json.dumps({**payload,"req_id":rid}))
        end=time.monotonic()+timeout
        while time.monotonic()<end:
            msg=json.loads(await asyncio.wait_for(self.ws.recv(),max(.1,end-time.monotonic())))
            if msg.get("req_id")==rid:
                if msg.get("error"):raise RuntimeError(msg["error"].get("message","Deriv request failed"))
                return msg
        raise TimeoutError("Deriv request timed out")

async def auth_socket(aid,a):
    token=decrypt(a["access_token_enc"]);expires=int(a["token_expires_at"] or 0);refresh=decrypt(a["refresh_token_enc"])
    if expires and expires<int(time.time())+90 and refresh:
        async with httpx.AsyncClient(timeout=15) as c:
            r=await c.post("https://auth.deriv.com/oauth2/token",data={"grant_type":"refresh_token","refresh_token":refresh,"client_id":APP_ID})
        if r.status_code!=200:raise RuntimeError("Deriv login expired. Reconnect the demo account.")
        d=r.json();token=d["access_token"];refresh=d.get("refresh_token",refresh);expires=int(d.get("expires_at",time.time()+d.get("expires_in",3600)))
        with pool.connection() as c:
            c.execute("UPDATE deriv_auto_accounts SET access_token_enc=%s,refresh_token_enc=%s,token_expires_at=%s,token_hash=%s WHERE account_id=%s",(encrypt(token),encrypt(refresh),expires,digest(token),aid));c.commit()
    async with httpx.AsyncClient(timeout=15) as c:
        r=await c.post(f"{API}/accounts/{aid}/otp",headers={"Authorization":f"Bearer {token}","Deriv-App-ID":APP_ID})
    if r.status_code!=200:raise RuntimeError("Cannot refresh Deriv session. Reconnect demo account.")
    ws=await websockets.connect(r.json()["data"]["url"],ping_interval=20,ping_timeout=20,max_size=2**20)
    return Socket(ws)

async def scan(authed,duration,currency):
    async with websockets.connect(PUBLIC_WS,ping_interval=20,ping_timeout=20,max_size=2**20) as raw:
        pub=Socket(raw);active=await pub.call({"active_symbols":"brief"})
        syms=[s for s in active.get("active_symbols",[]) if not s.get("is_trading_suspended") and s.get("market")=="synthetic_index"][:18]
        valid=[]
        for s in syms:
            code=str(s.get("underlying_symbol") or s.get("symbol") or "")
            if not code:continue
            try:
                h=await pub.call({"ticks_history":code,"count":1000,"end":"latest","style":"ticks"})
                prices=[float(x) for x in h.get("history",{}).get("prices",[])];pip=float(s.get("pip_size",2) or 2)
                row=analyse(code,prices,pip,duration)
                if not row:continue
                q=await authed.call({"proposal":1,"amount":1,"basis":"stake","contract_type":row["contract"],"currency":currency,"duration":duration,"duration_unit":"t","underlying_symbol":code,**({"barrier":row["barrier"]} if row["barrier"]!="—" else {})})
                p=q.get("proposal",{});ask=float(p.get("ask_price",0));pay=float(p.get("payout",0))
                if ask>0 and pay>0 and row["p"]*pay-ask>0 and row["lower"]>ask/pay:
                    row.update({"ev":row["p"]*pay-ask,"name":s.get("display_name",code)});valid.append(row)
            except Exception:continue
        return max(valid,key=lambda x:x["ev"]) if valid else None

async def monitor(sock,aid,cid):
    await sock.ws.send(json.dumps({"proposal_open_contract":1,"contract_id":cid,"subscribe":1,"req_id":900001}))
    while True:
        msg=json.loads(await asyncio.wait_for(sock.ws.recv(),90))
        if msg.get("error"):raise RuntimeError(msg["error"].get("message","Open-contract monitor failed"))
        if msg.get("msg_type")!="proposal_open_contract":continue
        p=msg.get("proposal_open_contract",{})
        if int(p.get("contract_id",0))!=cid:continue
        if p.get("is_sold") or p.get("status") in ("won","lost","sold","expired"):
            profit=float(p.get("profit",0) or 0)
            with pool.connection() as c:
                c.execute("UPDATE auto_trades SET profit=%s,status=%s,settled_at=now() WHERE contract_id=%s",(profit,str(p.get("status","settled")),cid))
                s=c.execute("SELECT realized_pnl,stop_loss,take_profit,martingale_enabled,martingale_multiplier,martingale_max_steps,loss_streak,stake FROM auto_sessions WHERE account_id=%s",(aid,)).fetchone();c.commit()
            pnl=float(s["realized_pnl"])+profit
            if pnl<=-float(s["stop_loss"]):update_session(aid,state="STOPPED",realized_pnl=pnl,open_contract_id=None,last_message=f"SESSION STOP-LOSS HIT · {pnl:+.2f}")
            elif pnl>=float(s["take_profit"]):update_session(aid,state="STOPPED",realized_pnl=pnl,open_contract_id=None,last_message=f"SESSION TAKE-PROFIT HIT · {pnl:+.2f}")
            else:
                current=session_row(aid);state="STOPPED" if current["state"]=="STOPPING" else "RUNNING"
                loss_streak=int(s["loss_streak"] or 0);next_stake=float(s["stake"]);martingale_note="stake reset to base"
                if bool(s["martingale_enabled"]) and profit<0:
                    loss_streak+=1
                    if loss_streak>int(s["martingale_max_steps"]):
                        state="STOPPED";martingale_note="maximum Martingale recovery losses reached"
                    else:
                        next_stake=float(s["stake"])*(float(s["martingale_multiplier"])**loss_streak)
                        martingale_note=f"next stake increased to {next_stake:.2f}"
                else: loss_streak=0
                update_session(aid,state=state,realized_pnl=pnl,open_contract_id=None,loss_streak=loss_streak,next_stake=next_stake,
                    last_message=f"Contract {cid} settled · {profit:+.2f} · session {pnl:+.2f} · {martingale_note}")
            return

async def run_session(aid):
    lock=locks.setdefault(aid,asyncio.Lock())
    if lock.locked():return
    async with lock:
      while True:
        s=session_row(aid)
        if not s or s["state"] not in ("RUNNING","STOPPING"):return
        a=account_row(aid)
        if not a:update_session(aid,state="PAUSED",last_message="Demo account credentials missing.");return
        sock=None
        try:
            sock=await auth_socket(aid,a)
            if s["open_contract_id"]:
                await monitor(sock,aid,int(s["open_contract_id"]))
                current=session_row(aid)
                if current and current["state"]=="RUNNING": await asyncio.sleep(15)
                continue
            if s["state"]=="STOPPING":update_session(aid,state="STOPPED",last_message="Stopped; no open contract remained.");return
            candidate=await scan(sock,int(s["duration"]),str(a["currency"]))
            current=session_row(aid)
            if not current or current["state"]!="RUNNING":
                if current and current["state"]=="STOPPING": update_session(aid,state="STOPPED",last_message="Stopped before the next purchase.")
                return
            if not candidate:
                update_session(aid,last_message="NO TRADE · no market passed the 95% confidence and payout gates.");await asyncio.sleep(20);continue
            trade_stake=float(s["next_stake"] or s["stake"])
            if trade_stake>float(a["balance"]):
                update_session(aid,state="STOPPED",last_message="STOPPED · next Martingale stake exceeds the last verified demo balance.")
                return
            q=await sock.call({"proposal":1,"amount":trade_stake,"basis":"stake","contract_type":candidate["contract"],"currency":str(a["currency"]),"duration":int(s["duration"]),"duration_unit":"t","underlying_symbol":candidate["symbol"],**({"barrier":candidate["barrier"]} if candidate["barrier"]!="—" else {})})
            p=q.get("proposal",{});ask=float(p.get("ask_price",0));pay=float(p.get("payout",0))
            if not p.get("id") or ask<=0 or pay<=0 or candidate["lower"]<=ask/pay or candidate["p"]*pay-ask<=0:
                update_session(aid,last_message="NO TRADE · fresh proposal failed validation.");await asyncio.sleep(5);continue
            current=session_row(aid)
            if not current or current["state"]!="RUNNING":
                if current and current["state"]=="STOPPING": update_session(aid,state="STOPPED",last_message="Stopped before the next purchase.")
                return
            b=await sock.call({"buy":p["id"],"price":ask});cid=int(b.get("buy",{}).get("contract_id",0))
            if not cid:raise RuntimeError("Deriv did not confirm a contract ID.")
            with pool.connection() as c:
                c.execute("INSERT INTO auto_trades(account_id,contract_id,symbol,contract_type,stake,payout,status) VALUES(%s,%s,%s,%s,%s,%s,'OPEN') ON CONFLICT(contract_id) DO NOTHING",(aid,cid,candidate["symbol"],candidate["contract"],float(s["next_stake"] or s["stake"]),pay));c.commit()
            update_session(aid,open_contract_id=cid,last_symbol=candidate["symbol"],last_contract=candidate["contract"],last_message=f"DEMO CONTRACT OPEN · #{cid} · {candidate['symbol']} {candidate['contract']}")
            await monitor(sock,aid,cid)
            current=session_row(aid)
            if current and current["state"]=="RUNNING": await asyncio.sleep(15)
        except asyncio.CancelledError:raise
        except Exception as e:
            update_session(aid,state="PAUSED",last_message=f"SAFE PAUSE · {str(e)[:150]} · reconnect demo account and resume.");return
        finally:
            if sock:
                try:await sock.ws.close()
                except Exception:pass

@app.exception_handler(Exception)
async def error_handler(request:Request,exc:Exception):
    return JSONResponse(status_code=500,content={"detail":"Engine service error. Check server logs."})
