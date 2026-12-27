"""The /admin/ console shell (served by FastAPI, no build step).

One shell for web and desktop: /api/admin/meta + settings metadata
decide what renders. Desktop loopback sessions are exchanged
silently; web admins log in here (independent of the workbench
login) and the token mirrors into an HttpOnly cookie server-side.
"""

ADMIN_HTML = r"""<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>PerioChart 管理界面</title>
<style>
*{box-sizing:border-box}body{font-family:system-ui,"Microsoft YaHei",sans-serif;background:#f5f7fa;margin:0;color:#1f2937}
header{background:#0f766e;color:#fff;padding:14px 22px;display:flex;align-items:center;gap:14px;flex-wrap:wrap}
header h1{font-size:19px;margin:0}header .mode{opacity:.85;font-size:13px}
header .sp{flex:1}button{padding:8px 14px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;cursor:pointer;font-size:14px}
button.primary{background:#0f766e;color:#fff;border-color:#0f766e}button.danger{background:#b91c1c;color:#fff;border-color:#b91c1c}
button:disabled{opacity:.45;cursor:not-allowed}button.small{padding:4px 10px;font-size:13px}
nav{display:flex;gap:8px;padding:14px 22px 0;flex-wrap:wrap}
nav button.active{background:#0f766e;color:#fff;border-color:#0f766e}
main{padding:16px 22px 40px;max-width:1180px;margin:0 auto}
.card{background:#fff;border-radius:12px;padding:18px 20px;box-shadow:0 1px 6px rgba(0,0,0,.06);margin-bottom:16px}
.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:14px}
.kv{font-size:14px;line-height:1.9}.kv b{color:#64748b;font-weight:600;margin-right:8px}
table{width:100%;border-collapse:collapse;font-size:14px}th,td{text-align:left;padding:8px 10px;border-bottom:1px solid #e5e7eb;vertical-align:top}
.tag{display:inline-block;padding:1px 8px;border-radius:999px;background:#e0f2f1;color:#0f766e;font-size:12px;margin-right:4px}
.tag.warn{background:#fef3c7;color:#92400e}.tag.grey{background:#e5e7eb;color:#475569}.tag.red{background:#fee2e2;color:#b91c1c}
label{display:block;margin:12px 0 5px;font-size:14px;font-weight:600}
input,select{width:100%;padding:9px 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:15px}
input:disabled,select:disabled{background:#f1f5f9;color:#94a3b8}
.row{display:flex;gap:14px;flex-wrap:wrap}.row>div{flex:1;min-width:180px}
.switch{display:flex;align-items:center;gap:10px;margin:10px 0}.switch input{width:auto;transform:scale(1.25)}
.note{color:#64748b;font-size:13px;line-height:1.6}.err{color:#b91c1c}.ok{color:#15803d}
#msg{margin:12px 22px 0;max-width:1180px;margin-left:auto;margin-right:auto;font-size:14px}
.login{max-width:420px;margin:9vh auto}
.modal-bg{position:fixed;inset:0;background:rgba(15,23,42,.45);display:flex;align-items:center;justify-content:center;z-index:50}
.modal{background:#fff;border-radius:12px;padding:22px;width:min(480px,92vw);max-height:88vh;overflow:auto}
.modal h3{margin:0 0 10px}.modal .btns{display:flex;gap:10px;justify-content:flex-end;margin-top:18px}
pre{white-space:pre-wrap;word-break:break-all;font-size:12px;background:#f8fafc;padding:10px;border-radius:8px}
h2{font-size:17px;margin:4px 0 12px}h3{font-size:15px;margin:16px 0 8px}
</style></head><body>
<header><h1>PerioChart 管理界面</h1><span class="mode" id="modeLabel"></span>
<span class="sp"></span><span id="who"></span>
<button id="logoutBtn" style="display:none">退出登录</button></header>
<div id="msg"></div>
<div id="root"><main><div class="card">正在加载…</div></main></div>
<script>
'use strict';
var TOKEN_KEY='perio_admin_token', NO_AUTO='perio_admin_no_auto';
var state={meta:null,user:null,tab:'status',users:[],userFilter:'all',settings:null,status:null};
function token(){return sessionStorage.getItem(TOKEN_KEY)||''}
function setToken(t){if(t)sessionStorage.setItem(TOKEN_KEY,t);else sessionStorage.removeItem(TOKEN_KEY)}
function esc(s){return String(s==null?'':s).replace(/[&<>"']/g,function(c){return{'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]})}
function msg(text,cls){var m=document.getElementById('msg');m.className=cls||'';m.textContent=text||''}
var reexchangeTried=0;
async function api(path,opts){
  opts=opts||{};var headers={'X-Perio-Admin':'1'};
  if(token())headers['Authorization']='Bearer '+token();
  if(opts.body&&typeof opts.body!=='string'&&!(window.FormData&&opts.body instanceof FormData)){headers['Content-Type']='application/json';opts.body=JSON.stringify(opts.body)}
  var res=await fetch(path,Object.assign({},opts,{headers:Object.assign(headers,opts.headers||{}),credentials:'same-origin'}));
  var body=await res.json().catch(function(){return{}});
  if(res.status===401&&state.meta&&state.meta.desktopExchangeAvailable&&
     sessionStorage.getItem(NO_AUTO)!=='1'&&Date.now()-reexchangeTried>10000&&
     path.indexOf('/api/admin/desktop/')!==0){
    // Session expired in the manager window: silently re-exchange
    // a fresh one-time code and retry once.
    reexchangeTried=Date.now();
    try{
      var c=await api('/api/admin/desktop/code',{method:'POST'});
      await api('/api/admin/desktop/exchange',{method:'POST',body:{code:c.code}});
      return api(path,opts);
    }catch(e){/* fall through to the 401 below */}
  }
  if(!res.ok){
    var d=body.detail;
    var text=(typeof d==='string')?d:((d&&d.message)||body.message||('请求失败（'+res.status+'）'));
    var err=new Error(text);err.status=res.status;err.code=(d&&d.code)||body.code||'';throw err;
  }
  return body;
}
function fmtBytes(n){if(n==null)return'—';var u=['B','KB','MB','GB','TB'],i=0;while(n>=1024&&i<4){n/=1024;i++}return n.toFixed(i?1:0)+' '+u[i]}
function fmtUptime(s){var d=Math.floor(s/86400),h=Math.floor(s%86400/3600),m=Math.floor(s%3600/60);return (d?d+' 天 ':'')+h+' 小时 '+m+' 分'}
function confirmBox(title,body,okText,danger){
  return new Promise(function(resolve){
    var bg=document.createElement('div');bg.className='modal-bg';
    bg.innerHTML='<div class="modal"><h3>'+esc(title)+'</h3><div>'+body+'</div>'+
      '<div class="btns"><button data-a="cancel">取消</button>'+
      '<button data-a="ok" class="'+(danger?'danger':'primary')+'">'+esc(okText||'确定')+'</button></div></div>';
    document.body.appendChild(bg);
    bg.addEventListener('click',function(e){
      var a=e.target.getAttribute&&e.target.getAttribute('data-a');
      if(a==='ok'){document.body.removeChild(bg);resolve(true)}
      if(a==='cancel'||e.target===bg){document.body.removeChild(bg);resolve(false)}
    });
  });
}
function promptBox(title,fields,okText){
  return new Promise(function(resolve){
    var bg=document.createElement('div');bg.className='modal-bg';
    var html='<div class="modal"><h3>'+esc(title)+'</h3>';
    fields.forEach(function(f){
      html+='<label>'+esc(f.label)+'</label><input data-k="'+esc(f.key)+'" type="'+(f.type||'text')+'" value="'+esc(f.value||'')+'" autocomplete="'+(f.autocomplete||'off')+'">';
    });
    html+='<div class="btns"><button data-a="cancel">取消</button><button data-a="ok" class="primary">'+esc(okText||'确定')+'</button></div></div>';
    bg.innerHTML=html;document.body.appendChild(bg);
    bg.addEventListener('click',function(e){
      var a=e.target.getAttribute&&e.target.getAttribute('data-a');
      if(a==='ok'){
        var out={};bg.querySelectorAll('input[data-k]').forEach(function(i){out[i.getAttribute('data-k')]=i.value});
        document.body.removeChild(bg);resolve(out);
      }
      if(a==='cancel'){document.body.removeChild(bg);resolve(null)}
    });
  });
}
async function boot(){
  try{state.meta=await api('/api/admin/meta')}catch(e){msg('无法连接服务器：'+e.message,'err');return}
  document.getElementById('modeLabel').textContent=
    (state.meta.mode==='desktop'?'桌面一体包':'Web 部署')+' · v'+state.meta.version;
  state.user=state.meta.user;
  if(state.user&&!state.user.is_admin){renderForbidden();return}
  if(!state.user&&state.meta.desktopExchangeAvailable&&sessionStorage.getItem(NO_AUTO)!=='1'){
    try{
      var c=await api('/api/admin/desktop/code',{method:'POST'});
      var ex=await api('/api/admin/desktop/exchange',{method:'POST',body:{code:c.code}});
      state.user=ex.user;
    }catch(e){/* fall through to login form */}
  }
  if(!state.user){renderLogin();return}
  renderShell();
}
function renderForbidden(){
  document.getElementById('root').innerHTML='<main><div class="card login"><h2>403 · 无权访问管理界面</h2>'+
    '<p class="note">当前账号不是管理员。普通用户请使用工作台；管理员账号与工作台账号互斥。</p>'+
    '<p><a href="/app/">前往工作台</a></p></div></main>';
}
function renderLogin(captcha){
  document.getElementById('logoutBtn').style.display='none';
  document.getElementById('who').textContent='';
  var next=new URLSearchParams(location.search).get('next')||'';
  document.getElementById('root').innerHTML='<main><div class="card login">'+
    '<h2>管理员登录</h2><p class="note">独立管理入口，仅管理员账号可登录；管理员不能进入工作台。</p>'+
    '<form id="loginForm"><label>用户名</label><input id="lu" autocomplete="username" required>'+
    '<label>密码</label><input id="lp" type="password" autocomplete="current-password" required>'+
    (captcha?'<label>图形验证码</label><div class="row"><div><input id="lc" autocomplete="off" required></div>'+
      '<div><img alt="验证码" style="height:42px" src="data:image/png;base64,'+esc(captcha.image_base64||'')+'"></div></div>':'')+
    '<p style="margin-top:18px"><button class="primary" style="width:100%" type="submit">登录管理界面</button></p></form>'+
    (state.meta&&state.meta.desktopExchangeAvailable?
      '<p class="note">本机桌面模式可免登录：<button class="small" id="autoBtn">直接进入</button></p>':'')+
    '</div></main>';
  var auto=document.getElementById('autoBtn');
  if(auto)auto.onclick=function(){sessionStorage.removeItem(NO_AUTO);boot()};
  document.getElementById('loginForm').addEventListener('submit',async function(e){
    e.preventDefault();msg('正在登录…');
    var form=new URLSearchParams({username:document.getElementById('lu').value.trim(),
      password:document.getElementById('lp').value});
    if(captcha){form.set('captcha_id',captcha.captcha_id);form.set('captcha_code',document.getElementById('lc').value.trim())}
    try{
      var res=await fetch('/api/v1/auth/login',{method:'POST',
        headers:{'Content-Type':'application/x-www-form-urlencoded'},body:form.toString()});
      var body=await res.json().catch(function(){return{}});
      if(res.status===428){
        var cap=await api('/api/v1/auth/captcha');msg('需要图形验证码，请填写后重试','err');renderLogin(cap);return;
      }
      if(!res.ok)throw new Error((typeof body.detail==='string')?body.detail:'登录失败，请检查用户名和密码');
      setToken(body.access_token);
      var me=await api('/api/v1/auth/me');
      if(!me.is_admin){setToken(null);msg('该账号不是管理员，不能登录管理界面','err');return}
      var sess=await api('/api/admin/session',{method:'POST',body:{next:next||null}});
      sessionStorage.removeItem(NO_AUTO);
      msg('');
      if(sess.next&&sess.next!=='/admin/'){location.href=sess.next;return}
      state.user=sess.user;renderShell();
    }catch(err){msg(err.message,'err')}
  });
}
function renderShell(){
  document.getElementById('who').textContent=state.user?state.user.username:'';
  document.getElementById('logoutBtn').style.display='';
  var tabs=[['status','系统状态'],['users','用户管理'],['settings','系统设置'],['backups','数据备份'],['audit','审计日志']];
  if(state.meta.mode==='desktop')tabs.push(['desktop','桌面运行']);
  document.getElementById('root').innerHTML=
    '<nav>'+tabs.map(function(t){
      return '<button data-tab="'+t[0]+'" class="'+(state.tab===t[0]?'active':'')+'">'+t[1]+'</button>';
    }).join('')+'</nav><main id="panel"><div class="card">正在加载…</div></main>';
  document.querySelectorAll('nav button').forEach(function(b){
    b.onclick=function(){state.tab=b.getAttribute('data-tab');renderShell()};
  });
  ({status:renderStatus,users:renderUsers,settings:renderSettings,backups:renderBackups,audit:renderAudit,desktop:renderDesktop})[state.tab]();
}
async function renderStatus(){
  var el=document.getElementById('panel');
  try{
    var s=await api('/api/admin/status');state.status=s;
    var addrs=s.addresses.map(function(a){
      return '<div>'+esc(a)+' <span class="note">工作台 '+esc(a)+'/app/ · 管理 '+esc(a)+'/admin/</span></div>';
    }).join('');
    el.innerHTML=
    '<div class="grid">'+
    '<div class="card kv"><h2>服务</h2><div><b>版本</b>'+esc(s.version)+'</div>'+
    '<div><b>模式</b>'+(s.mode==='desktop'?'桌面一体包':'Web 部署')+'</div>'+
    '<div><b>运行时长</b>'+fmtUptime(s.uptimeSeconds)+'</div>'+
    '<div><b>监听</b>'+(s.listen.port?esc(s.listen.host)+':'+s.listen.port:'由反向代理决定')+'</div>'+
    '<div><b>可访问地址</b>'+addrs+'</div></div>'+
    '<div class="card kv"><h2>数据库与磁盘</h2>'+
    '<div><b>数据库</b>'+esc(s.database.type)+' · '+(s.database.ok?'<span class="ok">健康</span>':'<span class="err">异常</span>')+'</div>'+
    '<div><b>库大小</b>'+fmtBytes(s.database.sizeBytes)+'</div>'+
    (s.dataDir?'<div><b>数据目录</b>'+esc(s.dataDir)+'</div>':'')+
    '<div><b>磁盘</b>'+(s.disk?('可用 '+fmtBytes(s.disk.free)+' / 共 '+fmtBytes(s.disk.total)):'—')+'</div></div>'+
    '<div class="card kv"><h2>用户与数据</h2>'+
    '<div><b>用户</b>共 '+s.users.total+'（管理员 '+s.users.admins+'，待审批 '+s.users.pending+'，已禁用 '+s.users.disabled+'）</div>'+
    '<div><b>患者/检查表</b>'+s.patients+' / '+s.charts+'</div>'+
    '<div><b>同步</b>'+(s.sync.enabled?'已开启':'已关闭')+' · 活跃设备 '+s.sync.devicesActive+
    ' · 已撤销 '+s.sync.devicesRevoked+' · 变更日志 '+s.sync.changelogRows+' 行</div></div>'+
    '</div>'+
    '<div class="card"><h2>最近错误日志</h2>'+
    (s.errorLogs.length?'<table><tr><th>时间</th><th>级别</th><th>来源</th><th>消息</th></tr>'+
      s.errorLogs.map(function(l){return '<tr><td>'+esc(l.at)+'</td><td>'+esc(l.level)+'</td><td>'+esc(l.logger)+'</td><td>'+esc(l.message)+'</td></tr>'}).join('')+'</table>'
      :'<p class="note">本次运行以来无警告或错误日志。</p>')+
    '<p><button class="small" id="refreshStatus">刷新</button></p></div>';
    document.getElementById('refreshStatus').onclick=renderStatus;
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}
async function renderUsers(){
  var el=document.getElementById('panel');
  try{
    var q=state.userFilter==='all'?'':'?approval_status='+state.userFilter;
    state.users=await api('/api/v1/admin/account/users'+q);
    var rows=state.users.map(function(u){
      var tags='';
      if(u.is_admin)tags+='<span class="tag">管理员</span>';
      if(u.approval_status==='pending')tags+='<span class="tag warn">待审批</span>';
      if(u.approval_status==='rejected')tags+='<span class="tag red">已拒绝</span>';
      if(!u.is_active)tags+='<span class="tag grey">已禁用</span>';
      var acts='';
      if(u.is_admin){
        acts='<span class="note">最后一个管理员，受保护</span>';
      }else{
        if(u.approval_status!=='approved')acts+='<button class="small" data-act="approve" data-id="'+u.id+'">通过审批</button> ';
        if(u.approval_status==='pending')acts+='<button class="small" data-act="reject" data-id="'+u.id+'">拒绝</button> ';
        acts+='<button class="small" data-act="toggle" data-id="'+u.id+'">'+(u.is_active?'禁用':'启用')+'</button> ';
        acts+='<button class="small" data-act="reset" data-id="'+u.id+'">重置密码</button> ';
        acts+='<button class="small" data-act="revoke" data-id="'+u.id+'">撤销会话</button>';
      }
      return '<tr><td>'+esc(u.username)+'</td><td>'+esc(u.email)+'</td><td>'+tags+'</td><td>'+acts+'</td></tr>';
    }).join('');
    el.innerHTML='<div class="card"><h2>用户管理</h2>'+
      '<p><button class="primary small" id="createUser">新建用户</button> '+
      ['all','pending','approved','rejected'].map(function(f){
        return '<button class="small'+(state.userFilter===f?' primary':'')+'" data-filter="'+f+'">'+
          ({all:'全部',pending:'待审批',approved:'已通过',rejected:'已拒绝'})[f]+'</button>';
      }).join(' ')+'</p>'+
      '<table><tr><th>用户名</th><th>邮箱</th><th>状态</th><th>操作</th></tr>'+rows+'</table></div>';
    el.querySelectorAll('[data-filter]').forEach(function(b){
      b.onclick=function(){state.userFilter=b.getAttribute('data-filter');renderUsers()};
    });
    document.getElementById('createUser').onclick=async function(){
      var v=await promptBox('新建用户（普通用户，创建后即可登录工作台）',[
        {key:'username',label:'用户名'},{key:'email',label:'邮箱',type:'email'},
        {key:'full_name',label:'姓名（可空）'},
        {key:'password',label:'初始密码（至少 8 位，含字母、数字和特殊字符）',type:'password',autocomplete:'new-password'}],'创建');
      if(!v)return;
      try{await api('/api/admin/users',{method:'POST',body:v});msg('用户已创建','ok');renderUsers()}
      catch(e){msg(e.message,'err')}
    };
    el.querySelectorAll('[data-act]').forEach(function(b){
      b.onclick=function(){userAction(b.getAttribute('data-act'),b.getAttribute('data-id'))};
    });
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}
async function userAction(act,id){
  var u=state.users.find(function(x){return x.id===id});
  try{
    if(act==='approve'){await api('/api/v1/admin/account/users/'+id+'/approval',{method:'PATCH',body:{status:'approved'}});msg('已通过审批','ok')}
    else if(act==='reject'){
      if(!await confirmBox('拒绝注册','确定拒绝用户「'+esc(u.username)+'」的注册申请吗？','拒绝',true))return;
      await api('/api/v1/admin/account/users/'+id+'/approval',{method:'PATCH',body:{status:'rejected',reason:'管理员拒绝'}});msg('已拒绝','ok');
    }else if(act==='toggle'){
      if(u.is_active&&!await confirmBox('禁用用户','禁用后「'+esc(u.username)+'」将无法登录，其桌面同步设备也会被撤销。确定禁用吗？','禁用',true))return;
      await api('/api/v1/admin/account/users/'+id,{method:'PATCH',body:{is_active:!u.is_active}});
      msg(u.is_active?'已禁用':'已启用','ok');
    }else if(act==='reset'){
      var v=await promptBox('重置「'+u.username+'」的密码',[
        {key:'password',label:'新密码（至少 8 位，含字母、数字和特殊字符）',type:'password',autocomplete:'new-password'}],'重置');
      if(!v)return;
      if(!await confirmBox('确认重置密码','重置后该用户旧密码立即失效，桌面同步设备被撤销。确定吗？','确定重置',true))return;
      await api('/api/admin/users/'+id+'/reset-password',{method:'POST',body:{password:v.password}});
      msg('密码已重置','ok');
    }else if(act==='revoke'){
      if(!await confirmBox('撤销会话','撤销后「'+esc(u.username)+'」所有已登录会话与桌面同步设备立即失效，需重新登录。确定吗？','撤销会话',true))return;
      await api('/api/admin/users/'+id+'/revoke-sessions',{method:'POST',body:{}});
      msg('会话已撤销','ok');
    }
    renderUsers();
  }catch(e){msg(e.message,'err')}
}
async function renderSettings(){
  var el=document.getElementById('panel');
  try{
    var s=await api('/api/admin/settings');state.settings=s;
    var groups={};
    s.items.forEach(function(it){(groups[it.group]=groups[it.group]||[]).push(it)});
    var html='<div class="card"><h2>系统设置</h2><p class="note">标「即时」的保存后立即生效；标「需重启」的改完需重启服务。灰色项由环境变量控制。</p>';
    Object.keys(groups).forEach(function(g){
      html+='<h3>'+esc(g)+'</h3>';
      groups[g].forEach(function(it){
        var tags='<span class="tag '+(it.apply==='immediate'?'':'warn')+'">'+(it.apply==='immediate'?'即时':'需重启')+'</span>';
        if(it.envOverridden)tags+='<span class="tag grey">env 控制'+(it.envKey?' · '+esc(it.envKey):'')+'</span>';
        html+='<div style="margin:14px 0"><div><b>'+esc(it.label)+'</b> '+tags+'</div>';
        if(it.type==='bool'){
          html+='<div class="switch"><input type="checkbox" data-key="'+it.key+'" '+(it.value?'checked':'')+(it.editable?'':' disabled')+'><span>'+(it.value?'开':'关')+'</span></div>';
        }else if(it.type==='int'){
          html+='<input type="number" data-key="'+it.key+'" value="'+esc(it.value)+'" min="'+(it.min||'')+'" max="'+(it.max||'')+'"'+(it.editable?'':' disabled')+' style="max-width:220px">';
        }else if(it.type==='select'){
          html+='<select data-key="'+it.key+'"'+(it.editable?'':' disabled')+' style="max-width:320px">'+
            it.options.map(function(o){return '<option '+(o===it.value?'selected ':'')+'value="'+esc(o)+'">'+esc(o)+'</option>'}).join('')+'</select>';
        }else{
          html+='<input data-key="'+it.key+'" value="'+esc(it.value)+'" disabled style="max-width:520px">';
        }
        html+='<div class="note">'+esc(it.note||'')+'</div></div>';
      });
    });
    html+='<p><button class="primary" id="saveSettings">保存设置</button></p></div>';
    el.innerHTML=html;
    document.getElementById('saveSettings').onclick=async function(){
      var payload={};
      el.querySelectorAll('[data-key]').forEach(function(input){
        var key=input.getAttribute('data-key');
        var item=s.items.find(function(x){return x.key===key});
        if(!item||!item.editable)return;
        if(['listenHost','listenPort'].indexOf(key)>=0)return; // 桌面运行区单独改
        if(item.type==='bool')payload[key]=input.checked;
        else if(item.type==='int')payload[key]=Number(input.value);
        else payload[key]=input.value;
      });
      try{
        await api('/api/admin/settings',{method:'PUT',body:payload});
        msg('设置已保存','ok');renderSettings();
      }catch(e){msg(e.message,'err')}
    };
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}

async function renderBackups(){
  var el=document.getElementById('panel');
  try{
    var data=await api('/api/admin/backups');var c=data.config||{};var items=data.items||[];
    var sourceLabel={manual:'手动',auto:'自动',upgrade:'升级前','pre-restore':'恢复前',upload:'上传',cli:'命令行'};
    var dirField;
    if(c.mode==='desktop'){
      dirField='<div class="row"><div style="flex:3"><input id="backupDir" value="'+esc(c.directory||'')+'"></div>'+
        '<div style="flex:1"><button id="chooseBackupDir">选择文件夹…</button></div></div>'+
        '<div class="note">选择文件夹仅限服务器本机操作；网络盘/U 盘请确认可用性与保管安全。切换后旧目录备份仍只读展示。</div>';
    }else if(c.allowedDirectories&&c.allowedDirectories.length){
      dirField='<select id="backupDir">'+c.allowedDirectories.map(function(d){
        return '<option '+(d===c.directory?'selected ':'')+'value="'+esc(d)+'">'+esc(d)+'</option>'}).join('')+'</select>'+
        '<div class="note">Web/Docker 版只能选择部署时挂载的白名单目录。</div>';
    }else{
      dirField='<input id="backupDir" value="'+esc(c.directory||'')+'" disabled>'+
        '<div class="note">Web/Docker 版备份目录由部署挂载决定，未配置白名单时不可修改。</div>';
    }
    var rows=items.map(function(b){
      return '<tr><td>'+esc(b.createdAt||'')+'<div class="note">'+esc(b.filename)+'</div></td>'+
      '<td>'+esc(sourceLabel[b.source]||b.source||'—')+'</td><td>'+fmtBytes(b.sizeBytes)+'</td>'+
      '<td>'+(b.integrity==='ok'?'<span class="tag">完整</span>':'<span class="tag warn">'+esc(b.integrity||'未校验')+'</span>')+
      (b.compatible===false?'<span class="tag red">不兼容</span>':'')+'</td>'+
      '<td><button class="small" data-bact="download" data-file="'+esc(b.filename)+'">下载</button> '+
      '<button class="small" data-bact="verify" data-file="'+esc(b.filename)+'">校验</button> '+
      '<button class="small" data-bact="restore" data-file="'+esc(b.filename)+'" '+(b.compatible===false?'disabled':'')+'>恢复</button> '+
      '<button class="small" data-bact="delete" data-file="'+esc(b.filename)+'">删除</button></td></tr>';
    }).join('');
    el.innerHTML='<div class="card"><h2>数据备份与恢复</h2>'+
    '<p class="note">备份仅包含数据库与校验元数据，不包含 .env 密钥、日志和下载包；恢复到新机器时需另行保管/重建密钥配置。</p>'+
    (c.lastError?'<p class="err">最近自动备份失败：'+esc(c.lastError)+'</p>':'')+
    '<div class="row"><div><label>自动备份</label><div class="switch"><input type="checkbox" id="backupEnabled" '+(c.enabled?'checked':'')+'><span>'+(c.enabled?'开':'关')+'</span></div></div>'+
    '<div><label>每天时间</label><input type="time" id="backupTime" value="'+esc(c.time||'02:30')+'"></div>'+
    '<div><label>自动备份保留份数</label><input type="number" id="backupRetain" min="3" max="365" value="'+esc(c.retain||14)+'"></div></div>'+
    '<label>备份文件夹</label>'+dirField+
    '<p><button class="primary" id="saveBackupConfig">保存备份设置</button> '+
    '<button id="runBackup">立即备份</button> '+
    '<label style="display:inline-block;margin:0"><span class="note">上传备份恢复：</span><input type="file" id="uploadBackup" accept=".db,.dump" style="width:auto"></label></p>'+
    '<p class="note">数据库类型：'+esc(c.dbType||'—')+'；上次成功：'+esc(c.lastSuccessAt||'暂无')+'。手动备份不自动清理；升级前/恢复前备份各保留 5 份。</p></div>'+
    '<div class="card"><h2>备份列表</h2>'+
    (items.length?'<table><tr><th>时间/文件</th><th>来源</th><th>大小</th><th>状态</th><th>操作</th></tr>'+rows+'</table>'
      :'<p class="note">暂无备份，点击「立即备份」创建第一份。</p>')+'</div>';
    document.getElementById('saveBackupConfig').onclick=async function(){
      try{await api('/api/admin/backups/config',{method:'PUT',body:{
        enabled:document.getElementById('backupEnabled').checked,
        time:document.getElementById('backupTime').value,
        retain:Number(document.getElementById('backupRetain').value),
        directory:document.getElementById('backupDir').value}});
        msg('备份设置已保存','ok');renderBackups()}
      catch(e){msg(e.message,'err')}
    };
    document.getElementById('runBackup').onclick=async function(){
      this.disabled=true;msg('正在备份…');
      try{var r=await api('/api/admin/backups/run',{method:'POST',body:{}});
        msg('备份完成：'+(r.filename||r.file||'')+'（'+fmtBytes(r.sizeBytes)+'）','ok');renderBackups()}
      catch(e){msg(e.message,'err');this.disabled=false}
    };
    var choose=document.getElementById('chooseBackupDir');
    if(choose)choose.onclick=async function(){
      try{
        await api('/api/admin/backups/choose-directory',{method:'POST',body:{}});
        msg('已通知托盘管理器打开文件夹选择器，请在服务器本机选择…');
        for(var i=0;i<60;i++){
          await new Promise(function(r){setTimeout(r,1000)});
          var r=await api('/api/admin/backups/choose-directory');
          if(!r.pending){if(r.path){document.getElementById('backupDir').value=r.path;msg('已选择文件夹，确认无误后保存设置','ok')}else msg('未选择文件夹','err');return}
        }
        msg('等待选择超时，请确认托盘管理器正在运行','err');
      }catch(e){msg(e.message,'err')}
    };
    document.getElementById('uploadBackup').onchange=async function(){
      if(!this.files.length)return;
      var fd=new FormData();fd.append('file',this.files[0]);msg('正在上传并校验…');
      try{await api('/api/admin/backups/upload',{method:'POST',body:fd});
        msg('备份已上传并通过校验，可在列表中恢复','ok');renderBackups()}
      catch(e){msg(e.message,'err')}
    };
    el.querySelectorAll('[data-bact]').forEach(function(b){
      b.onclick=function(){backupAction(b.getAttribute('data-bact'),b.getAttribute('data-file'))};
    });
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}
async function backupAction(act,file){
  try{
    if(act==='download'){
      var headers={'X-Perio-Admin':'1'};if(token())headers['Authorization']='Bearer '+token();
      var res=await fetch('/api/admin/backups/'+encodeURIComponent(file)+'/download',{headers:headers,credentials:'same-origin'});
      if(!res.ok)throw new Error('下载失败（'+res.status+'）');
      var blob=await res.blob();var a=document.createElement('a');
      a.href=URL.createObjectURL(blob);a.download=file;a.click();URL.revokeObjectURL(a.href);return;
    }
    if(act==='verify'){
      var v=await api('/api/admin/backups/'+encodeURIComponent(file)+'/verify',{method:'POST',body:{}});
      msg(v.integrity==='ok'?'校验通过：'+file:'校验异常：'+(v.integrity||file),v.integrity==='ok'?'ok':'err');renderBackups();return;
    }
    if(act==='delete'){
      if(!await confirmBox('删除备份','确定删除备份「'+esc(file)+'」吗？此操作不可恢复。','删除',true))return;
      await api('/api/admin/backups/'+encodeURIComponent(file),{method:'DELETE'});
      msg('备份已删除','ok');renderBackups();return;
    }
    if(act==='restore'){
      var v=await promptBox('恢复备份：'+file,[
        {key:'password',label:'管理员密码（二次确认）',type:'password',autocomplete:'current-password'},
        {key:'confirmText',label:'输入「恢复」确认覆盖当前数据库'}],'恢复');
      if(!v)return;
      if(v.confirmText!=='恢复'){msg('确认文本不正确，未恢复','err');return}
      msg('正在恢复，恢复前会自动备份当前数据库…');
      await api('/api/admin/backups/restore',{method:'POST',body:{filename:file,password:v.password,confirmText:v.confirmText}});
      setToken(null);sessionStorage.setItem(NO_AUTO,'1');
      msg('恢复完成，所有会话已失效，请重新登录','ok');state.user=null;renderLogin();return;
    }
  }catch(e){msg(e.message,'err')}
}
async function renderAudit(){
  var el=document.getElementById('panel');
  try{
    var biz=await api('/api/admin/audit?limit=50');
    var acct=await api('/api/v1/admin/account/audit-logs?page=1&page_size=50');
    function rows(items,cols){
      if(!items||!items.length)return '<p class="note">暂无记录。</p>';
      return '<table><tr>'+cols.map(function(c){return '<th>'+c[0]+'</th>'}).join('')+'</tr>'+
        items.map(function(it){return '<tr>'+cols.map(function(c){return '<td>'+esc(it[c[1]]==null?'':it[c[1]])+'</td>'}).join('')+'</tr>'}).join('')+'</table>';
    }
    el.innerHTML='<div class="card"><h2>业务审计</h2>'+
      '<p><button class="small" id="purgeAudit">按保留策略清理审计</button></p>'+
      rows(biz.items,[['时间','occurred_at'],['操作者','actor_name'],['动作','action'],['摘要','summary']])+
      '<h3>账号审计</h3>'+
      rows(acct.items,[['时间','created_at'],['事件','event'],['用户ID','user_id'],['IP','ip']])+'</div>';
    document.getElementById('purgeAudit').onclick=async function(){
      if(!await confirmBox('清理审计日志','按保留策略删除超期审计事件与快照，此操作不可恢复。确定吗？','清理',true))return;
      try{var r=await api('/api/admin/audit/purge',{method:'POST',body:{}});
        msg('已清理事件 '+r.purged_events+' 条、快照 '+r.purged_snapshots+' 条','ok');renderAudit()}
      catch(e){msg(e.message,'err')}
    };
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}
async function renderDesktop(){
  var el=document.getElementById('panel');
  try{
    var s=state.status||await api('/api/admin/status');state.status=s;
    el.innerHTML='<div class="card"><h2>桌面运行</h2>'+
    '<div class="kv"><div><b>数据目录</b>'+esc(s.dataDir||'—')+'</div>'+
    '<div><b>当前监听</b>'+esc(s.listen.host)+':'+s.listen.port+'（默认局域网访问）</div></div>'+
    '<h3>监听地址与端口</h3><div class="row">'+
    '<div><label>访问范围</label><select id="dHost">'+
    '<option value="0.0.0.0"'+(s.listen.host==='0.0.0.0'?' selected':'')+'>院内局域网可访问（推荐）</option>'+
    '<option value="127.0.0.1"'+(s.listen.host==='127.0.0.1'?' selected':'')+'>仅本机访问</option></select></div>'+
    '<div><label>端口</label><input id="dPort" type="number" min="1" max="65535" value="'+s.listen.port+'"></div></div>'+
    '<p><button id="checkPort">检测端口占用</button> <button class="primary" id="saveListen">保存并重启服务</button></p>'+
    '<p class="note">保存后经托盘管理器重启服务并自动重连新端口；若新端口被占用，服务启动时自动回退旧端口。改端口后请同步确认 Windows 防火墙入站规则。</p>'+
    '<h3>数据与服务</h3><p>'+
    '<button id="backupBtn">数据备份与恢复</button> '+
    '<button id="openDirBtn">打开数据文件夹</button> '+
    '<button id="restartBtn">重启服务</button></p>'+
    '<p class="note">开机自启与托盘：在系统托盘的 PerioChart 图标菜单里开关「开机自启」；关闭管理器窗口只最小化到托盘，不停止服务。打开文件夹/重启经托盘管理器执行，管理器未运行时请先从开始菜单打开 PerioChart 管理。</p>'+
    '</div>';
    function listenPayload(){return{host:document.getElementById('dHost').value,port:Number(document.getElementById('dPort').value)}}
    document.getElementById('checkPort').onclick=async function(){
      try{
        var r=await api('/api/admin/desktop/port-check',{method:'POST',body:listenPayload()});
        msg(r.current?'这是当前正在使用的端口':(r.available?'端口可用':'端口已被占用，请换一个'),r.available?'ok':'err');
      }catch(e){msg(e.message,'err')}
    };
    document.getElementById('saveListen').onclick=async function(){
      var p=listenPayload();
      if(!await confirmBox('修改监听端口','将改为 '+esc(p.host)+':'+p.port+' 并重启服务，期间工作台短暂不可用。确定吗？','保存并重启',true))return;
      try{
        var r=await api('/api/admin/desktop/listen',{method:'PUT',body:p});
        if(!r.restartRequired){msg('监听设置未变化','ok');return}
        await api('/api/admin/desktop/request',{method:'POST',body:{action:'restart-service'}});
        msg('已保存，正在重启服务并重连新端口…');
        pollReconnect(p.port,r.previousPort);
      }catch(e){msg(e.message,'err')}
    };
    document.getElementById('backupBtn').onclick=function(){state.tab='backups';renderShell()};
    document.getElementById('openDirBtn').onclick=async function(){
      try{await api('/api/admin/desktop/request',{method:'POST',body:{action:'open-data-dir'}});
        msg('已通知托盘管理器打开数据文件夹','ok')}
      catch(e){msg(e.message,'err')}
    };
    document.getElementById('restartBtn').onclick=async function(){
      if(!await confirmBox('重启服务','重启期间工作台短暂不可用。确定吗？','重启',true))return;
      try{await api('/api/admin/desktop/request',{method:'POST',body:{action:'restart-service'}});
        msg('已通知托盘管理器重启服务，稍后刷新本页','ok')}
      catch(e){msg(e.message,'err')}
    };
  }catch(e){el.innerHTML='<div class="card err">'+esc(e.message)+'</div>'}
}
function pollReconnect(newPort,oldPort){
  var tries=0;
  var timer=setInterval(async function(){
    tries++;
    try{
      var res=await fetch('http://127.0.0.1:'+newPort+'/api/health');
      if(res.ok){clearInterval(timer);location.href='http://127.0.0.1:'+newPort+'/admin/';return}
    }catch(e){}
    if(tries>40){
      clearInterval(timer);
      msg('新端口长时间未响应，可能已自动回退旧端口 '+oldPort+'，请从托盘重新打开管理界面','err');
    }
  },1500);
}
document.getElementById('logoutBtn').onclick=async function(){
  sessionStorage.setItem(NO_AUTO,'1');setToken(null);
  try{await api('/api/admin/session',{method:'DELETE'})}catch(e){}
  state.user=null;msg('已退出登录','ok');renderLogin();
};
boot();
</script></body></html>
"""
