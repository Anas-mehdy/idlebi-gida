'use client';

import React, { useState, useEffect, use } from 'react';
import { ShieldCheck, AlertCircle, Loader2, FileWarning, UserX } from 'lucide-react';

export default function AccessTokenPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = use(params);

  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState('');
  const [errorTitle, setErrorTitle] = useState('رابط الدخول غير صالح');
  const [httpStatus, setHttpStatus] = useState<number | null>(null);

  const [confirm, setConfirm] = useState(false);
  const [requestApproval, setRequestApproval] = useState(false);
  useEffect(() => {
    let cancelled = false;
    async function verifyAndRegister() {
      if (cancelled) return;
      try {
        setLoading(true);
        setErrorMsg('');

        // Collect device metadata & lightweight stable fingerprint
        const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
        let browser = 'غير معروف';
        let os = 'غير معروف';

        if (ua.includes('Chrome') && !ua.includes('Edge')) browser = 'Chrome';
        else if (ua.includes('Safari') && !ua.includes('Chrome')) browser = 'Safari';
        else if (ua.includes('Firefox')) browser = 'Firefox';
        else if (ua.includes('Edge')) browser = 'Edge';

        if (ua.includes('Windows')) os = 'Windows';
        else if (ua.includes('Android')) os = 'Android';
        else if (ua.includes('iPhone') || ua.includes('iPad')) os = 'iOS';
        else if (ua.includes('Mac')) os = 'macOS';

        const screenInfo = typeof window !== 'undefined' && window.screen ? `${window.screen.width}x${window.screen.height}x${window.screen.colorDepth}` : '';
        const lang = typeof navigator !== 'undefined' ? (navigator.language || '') : '';
        const tz = typeof Intl !== 'undefined' ? (Intl.DateTimeFormat().resolvedOptions().timeZone || '') : '';
        const fingerprint = `${screenInfo}|${lang}|${tz}|${os}`;

        let backupToken = null, backupPendingToken = null;
        try {
          backupToken = localStorage.getItem('customer_device_backup_token');
          backupPendingToken = localStorage.getItem('customer_pending_backup_token');
        } catch { /* Use HttpOnly cookies. */ }

        const res = await fetch('/api/access/verify-link', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ 
            token, requestApproval,
            deviceName: `${os} - ${browser}`,
            browser,
            os,
            fingerprint,
            backupToken,
            backupPendingToken
          })
        });

        if (cancelled) return;
        setHttpStatus(res.status);

        const responseText = await res.text();
        let data: any = null;
        try {
          data = responseText ? JSON.parse(responseText) : null;
        } catch (parseErr) {
          console.error('Failed to parse JSON response from verify-link API:', parseErr, responseText);
        }

        if (!data) {
          setErrorTitle('خطأ في الاستجابة');
          setErrorMsg('تلقى المتصفح رداً غير متوقع أو فارغاً من المخدم.');
          return;
        }

        if (data.status === 'confirmation_required') {
          setConfirm(true);
          return;
        }
        if (!res.ok || !data.success) {
          if (data.redirectTo) { window.location.replace(data.redirectTo); return; }
          if (res.status === 404) {
            setErrorTitle('رابط غير موجود');
            setErrorMsg(data.error || 'رابط الدخول الخاص غير موجود، يرجى التأكد من الرمز المستعمل.');
          } else if (res.status === 410) {
            setErrorTitle('رابط ملغى أو منتهي');
            setErrorMsg(data.error || 'رابط الدخول هذا تم إبطاله أو انتهت صلاحيته.');
          } else if (res.status === 403) {
            setErrorTitle('حساب موقوف');
            setErrorMsg(data.error || 'حساب هذا الزبون موقوف حالياً من قبل الإدارة.');
          } else if (res.status === 500) {
            setErrorTitle('خطأ تقني في المخدم');
            setErrorMsg(data.error || 'حدث خطأ تقني داخلي أثناء فحص الرابط.');
          } else {
            setErrorTitle('تعذر الدخول');
            setErrorMsg(data.error || 'حدث خطأ أثناء فحص صلاحية رابط الدخول.');
          }
          return;
        }

        // New credentials stay in HttpOnly cookies. Retire legacy backups after migration.
        try {
          if (!data.alreadyApproved || data.customerId !== localStorage.getItem('cart_owner')) {
            localStorage.removeItem('idelbi_cart');
          }
          localStorage.removeItem('customer_device_backup_token');
          localStorage.removeItem('customer_pending_backup_token');
        } catch { /* Cookies still work without storage. */ }

        if (data.alreadyApproved === true) {
          window.location.href = data.redirectTo || '/';
          return;
        }

        // Redirect to status page (pending approval or limit reached)
        window.location.href = data.redirectTo || '/access/status?reason=pending';
      } catch (err: any) {
        console.error('Network or client error verifying link:', err);
        setErrorTitle('خطأ في الاتصال');
        setErrorMsg(err.message || 'تعذر الاتصال بالمخدم للتحقق من الرابط.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    // Serialize in-flight requests across tabs so the second one sees the cookie.
    if (navigator.locks) void navigator.locks.request('idlebi-registration', verifyAndRegister);
    else void verifyAndRegister();
    return () => { cancelled = true; };
  }, [token, requestApproval]);

  if (confirm && !loading) return (
    <main className="min-h-screen grid place-items-center bg-slate-50 p-4" dir="rtl">
      <section className="w-full max-w-sm space-y-4 rounded-3xl bg-white p-6 text-center shadow-sm">
        <ShieldCheck className="mx-auto h-10 w-10 text-teal-700" />
        <h1 className="font-black text-lg">هل تريد اعتماد هذا المتصفح؟</h1>
        <p className="text-sm leading-7 text-slate-600">إذا سبق اعتمادك، افتح الرابط في المتصفح نفسه خارج واتساب، وتأكد أنك لا تستخدم التصفح الخفي. لا ترسل طلباً آخر إلا إذا كنت تريد اعتماد متصفح جديد.</p>
        <button className="w-full rounded-xl bg-teal-700 p-3 font-bold text-white"
          onClick={() => { setConfirm(false); setLoading(true); setRequestApproval(true); }}>طلب اعتماد هذا المتصفح</button>
      </section>
    </main>
  );

  if (loading) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 font-sans text-right" dir="rtl">
        <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-xl text-center space-y-4 max-w-sm w-full">
          <div className="w-14 h-14 bg-emerald-50 text-emerald-600 rounded-2xl flex items-center justify-center mx-auto shadow-sm">
            <Loader2 className="w-8 h-8 animate-spin" />
          </div>
          <div className="space-y-1">
            <h2 className="text-base font-black text-slate-800">جارٍ التحقق من الرابط والجهاز…</h2>
            <p className="text-xs text-slate-400">يرجى الانتظار لحظة واحدة</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col items-center justify-center p-4 font-sans text-right" dir="rtl">
      <div className="bg-white p-8 rounded-3xl border border-slate-200 shadow-xl text-center space-y-5 max-w-md w-full">
        <div className={`w-14 h-14 rounded-2xl flex items-center justify-center mx-auto shadow-sm border ${
          httpStatus === 410 ? 'bg-amber-50 border-amber-200 text-amber-600' :
          httpStatus === 403 ? 'bg-orange-50 border-orange-200 text-orange-600' :
          'bg-rose-50 border-rose-200 text-rose-600'
        }`}>
          {httpStatus === 410 ? <FileWarning className="w-7 h-7" /> :
           httpStatus === 403 ? <UserX className="w-7 h-7" /> :
           <AlertCircle className="w-7 h-7" />}
        </div>
        <div className="space-y-2">
          <h1 className="text-lg font-bold text-slate-800">{errorTitle}</h1>
          <p className="text-xs text-slate-500 leading-relaxed">{errorMsg}</p>
        </div>
        <div className="pt-2 border-t border-slate-100">
          <p className="text-xs text-slate-400">يرجى التواصل مع إدارة المتجر للحصول على رابط جديد.</p>
        </div>
      </div>
    </div>
  );
}
