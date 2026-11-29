// Cloudflare Worker for the private service request form.
// Required secrets: BOT_TOKEN, ADMIN_CHAT_ID, TELEGRAM_WEBHOOK_SECRET, WEBHOOK_SETUP_KEY
// Required KV binding: REQUESTS
const SITE_ORIGIN = "https://salah1996hadi-ship-it.github.io";
const SITE_PATH = "/million-land-form";

function headers(origin) {
  const h = {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "Referrer-Policy": "no-referrer",
    "Vary": "Origin"
  };
  if (origin === SITE_ORIGIN) {
    h["Access-Control-Allow-Origin"] = SITE_ORIGIN;
    h["Access-Control-Allow-Methods"] = "GET, POST, OPTIONS";
    h["Access-Control-Allow-Headers"] = "Content-Type";
    h["Access-Control-Max-Age"] = "86400";
  }
  return h;
}
function json(data, status=200, origin="") {
  return new Response(JSON.stringify(data), {status, headers: headers(origin)});
}
function allowedOrigin(req) {
  const origin = req.headers.get("Origin") || "";
  return origin === SITE_ORIGIN;
}
function randomHex(bytes) {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map(x => x.toString(16).padStart(2,"0")).join("");
}
function sameSecret(a,b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  let out = 0;
  for (let i=0;i<a.length;i++) out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return out === 0;
}
async function telegram(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method:"POST", headers:{"Content-Type":"application/json"}, body:JSON.stringify(body)
  });
  const j = await r.json();
  if (!r.ok || !j.ok) throw new Error("Telegram request failed");
  return j.result;
}
async function getReq(env,id) {
  if (!/^[A-Z0-9-]{8,60}$/.test(id)) return null;
  return await env.REQUESTS.get("req:"+id,"json");
}
async function putReq(env,x) {
  await env.REQUESTS.put("req:"+x.id,JSON.stringify(x),{expirationTtl:60*60*24*30});
}
async function rateLimit(env,req,kind,max=5) {
  const ip = req.headers.get("CF-Connecting-IP") || "unknown";
  const minute = Math.floor(Date.now()/60000);
  const key = `rate:${kind}:${minute}:${ip}`;
  const current = Number(await env.REQUESTS.get(key) || "0");
  if (current >= max) return false;
  await env.REQUESTS.put(key,String(current+1),{expirationTtl:120});
  return true;
}
function validText(v,max) {
  return typeof v === "string" && v.trim().length > 0 && v.length <= max;
}
async function notifyNewRequest(env,x) {
  const text =
`طلب خدمة خاصة جديد
رقم الطلب: ${x.id}
الاسم: ${x.name}
المواليد: ${x.birth}
الهاتف: ${x.phone}
المحافظة: ${x.province}
العنوان: ${x.address}
ملاحظات: ${x.details || "لا يوجد"}
الحالة: بانتظار إثبات الدفع
تنبيه: هذه خدمة خاصة وليست رسماً حكومياً. لا توافق على الطلب قبل وصول الإيصال ومراجعته.`;
  await telegram(env,"sendMessage",{chat_id:env.ADMIN_CHAT_ID,text});
}
async function notifyReceipt(env,x,file,note) {
  const form = new FormData();
  form.append("chat_id",env.ADMIN_CHAT_ID);
  form.append("photo",file,file.name || "receipt.jpg");
  form.append("caption",
`إثبات دفع للمراجعة اليدوية
رقم الطلب: ${x.id}
الاسم: ${x.name}
ملاحظة الدفع: ${note || "لا توجد"}
راجع الإيصال يدوياً. لا تطلب من الزبون PIN أو رمز شحن سري.
الموافقة تعني استلام طلب الخدمة الخاصة فقط.`);
  form.append("reply_markup",JSON.stringify({inline_keyboard:[[
    {text:"موافقة على استلام الخدمة",callback_data:`${x.id}|approve`},
    {text:"رفض الطلب",callback_data:`${x.id}|reject`}
  ]]}));
  const r=await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/sendPhoto`,{method:"POST",body:form});
  const j=await r.json();
  if(!r.ok || !j.ok) throw new Error("Telegram photo send failed");
}
async function handleWebhook(req,env) {
  const supplied=req.headers.get("X-Telegram-Bot-Api-Secret-Token") || "";
  if(!env.TELEGRAM_WEBHOOK_SECRET || !supplied || !sameSecret(supplied,env.TELEGRAM_WEBHOOK_SECRET)) return json({error:"Unauthorized"},401);
  let update;
  try { update=await req.json(); } catch(e) { return json({error:"Bad JSON"},400); }
  const q=update.callback_query;
  if(!q) return json({ok:true});
  const [id,action]=(q.data || "").split("|");
  const isAdminUser=String(q.from?.id || "")===String(env.ADMIN_CHAT_ID);
  const isAdminChat=String(q.message?.chat?.id || "")===String(env.ADMIN_CHAT_ID);
  if(!isAdminUser || !isAdminChat) {
    await telegram(env,"answerCallbackQuery",{callback_query_id:q.id,text:"غير مخوّل",show_alert:true});
    return json({ok:true});
  }
  const x=await getReq(env,id);
  if(!x || x.status!=="payment_received" || !["approve","reject"].includes(action)) {
    await telegram(env,"answerCallbackQuery",{callback_query_id:q.id,text:"الطلب غير مؤهل للمراجعة أو انتهت صلاحيته",show_alert:true});
    return json({ok:true});
  }
  x.status=action==="approve"?"approved":"rejected";
  x.reviewedAt=new Date().toISOString();
  await putReq(env,x);
  await telegram(env,"answerCallbackQuery",{callback_query_id:q.id,text:action==="approve"?"تمت الموافقة":"تم الرفض"});
  await telegram(env,"editMessageReplyMarkup",{chat_id:env.ADMIN_CHAT_ID,message_id:q.message.message_id,reply_markup:{inline_keyboard:[]}});
  await telegram(env,"sendMessage",{chat_id:env.ADMIN_CHAT_ID,text:`تم تحديث الطلب ${id}: ${x.status==="approved"?"موافقة على استلام طلب الخدمة":"رفض الطلب"}`});
  return json({ok:true});
}
export default {
 async fetch(req,env) {
  const url=new URL(req.url);
  const origin=req.headers.get("Origin") || "";
  if(url.pathname==="/telegram-webhook" && req.method==="POST") {
    return await handleWebhook(req,env);
  }
  if(url.pathname==="/admin/set-webhook" && req.method==="GET") {
    const key=url.searchParams.get("key") || "";
    if(!env.WEBHOOK_SETUP_KEY || !key || !sameSecret(key,env.WEBHOOK_SETUP_KEY)) return json({error:"Unauthorized"},401,origin);
    if(!env.BOT_TOKEN || !env.TELEGRAM_WEBHOOK_SECRET) return json({error:"Missing Telegram secrets"},500,origin);
    try {
      const result=await telegram(env,"setWebhook",{
        url:`${url.origin}/telegram-webhook`,
        secret_token:env.TELEGRAM_WEBHOOK_SECRET,
        allowed_updates:["callback_query"]
      });
      return json({ok:true,result:"Webhook configured"},200,origin);
    } catch(e) { return json({error:"تعذر إعداد Webhook. تحقق من إعدادات البوت."},500,origin); }
  }
  if(req.method==="OPTIONS") {
    if(!allowedOrigin(req)) return new Response(null,{status:403});
    return new Response(null,{status:204,headers:headers(origin)});
  }
  if(!allowedOrigin(req)) return json({error:"Origin not allowed"},403,origin);

  if(url.pathname==="/api/create" && req.method==="POST") {
    if(!await rateLimit(env,req,"create",5)) return json({error:"محاولات كثيرة. انتظر دقيقة ثم حاول مجدداً."},429,origin);
    try {
      const length=Number(req.headers.get("Content-Length") || "0");
      if(length>20000) return json({error:"حجم البيانات كبير"},413,origin);
      const b=await req.json();
      for(const [k,m] of [["name",90],["birth",10],["phone",18],["province",40],["address",140]]) {
        if(!validText(b[k],m)) return json({error:"يرجى إكمال الحقول المطلوبة بشكل صحيح"},400,origin);
      }
      if(!b.consent) return json({error:"الموافقة على استخدام البيانات مطلوبة"},400,origin);
      if(!/^\d{4}-\d{2}-\d{2}$/.test(b.birth) || b.birth>new Date().toISOString().slice(0,10))
        return json({error:"تاريخ الميلاد غير صحيح"},400,origin);
      if(!/^[0-9+\s()-]{7,18}$/.test(b.phone)) return json({error:"رقم الهاتف غير صحيح"},400,origin);
      const id="MLF-"+Date.now().toString(36).toUpperCase()+"-"+randomHex(3).toUpperCase();
      const accessToken=randomHex(24);
      const x={
        id,accessToken,
        name:b.name.trim(),birth:b.birth,phone:b.phone.trim(),
        province:b.province.trim(),address:b.address.trim(),
        details:typeof b.details==="string"?b.details.slice(0,500):"",
        status:"created",createdAt:new Date().toISOString()
      };
      await putReq(env,x);
      await notifyNewRequest(env,x);
      return json({requestId:id,accessToken},200,origin);
    } catch(e) { return json({error:"تعذر إنشاء الطلب أو إشعار الإدارة. حاول لاحقاً."},500,origin); }
  }

  if(url.pathname==="/api/payment" && req.method==="POST") {
    if(!await rateLimit(env,req,"payment",5)) return json({error:"محاولات كثيرة. انتظر دقيقة ثم حاول مجدداً."},429,origin);
    try {
      const fd=await req.formData();
      const id=String(fd.get("requestId") || "");
      const token=String(fd.get("accessToken") || "");
      const file=fd.get("proof");
      const x=await getReq(env,id);
      if(!x || !sameSecret(x.accessToken,token)) return json({error:"بيانات المتابعة غير صحيحة"},403,origin);
      if(x.status!=="created") return json({error:"تم استلام إثبات سابقاً أو أن الطلب مغلق"},409,origin);
      if(!(file instanceof File) || file.size<1 || file.size>4*1024*1024 ||
         !["image/jpeg","image/png","image/webp"].includes(file.type))
        return json({error:"صورة الإيصال غير صالحة أو أكبر من 4MB"},400,origin);
      const note=String(fd.get("paymentNote") || "").slice(0,160);
      await notifyReceipt(env,x,file,note);
      x.status="payment_received";
      x.paymentReceivedAt=new Date().toISOString();
      await putReq(env,x);
      return json({ok:true},200,origin);
    } catch(e) { return json({error:"تعذر إرسال إثبات الدفع. حاول لاحقاً."},500,origin); }
  }

  if(url.pathname==="/api/status" && req.method==="GET") {
    const id=url.searchParams.get("id") || "";
    const token=url.searchParams.get("token") || "";
    const x=await getReq(env,id);
    if(!x || !sameSecret(x.accessToken,token)) return json({error:"الطلب غير موجود أو رابط المتابعة غير صحيح"},404,origin);
    return json({status:x.status,createdAt:x.createdAt,reviewedAt:x.reviewedAt || null},200,origin);
  }
  return json({error:"Not found"},404,origin);
 }
};
