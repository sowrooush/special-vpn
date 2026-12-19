<div align="center">

<img src="docs/icon.png" width="96" alt="">

# Special VPN

کلاینت VPN برای ویندوز و اندروید<br>
سایت‌های ایرانی مستقیم باز می‌شوند، بقیه‌ی اینترنت از سرور شما رد می‌شود.

**[دانلود آخرین نسخه](https://github.com/sowrooush/special-vpn/releases/latest)**

<img src="docs/windows.png" width="720" alt="نسخه‌ی ویندوز، در حال اتصال">

<img src="docs/phone-home.png" width="190" alt="صفحه‌ی خانه"> <img src="docs/phone-servers.png" width="190" alt="فهرست سرورها"> <img src="docs/phone-routes.png" width="190" alt="مسیر هر سایت"> <img src="docs/phone-shut.png" width="190" alt="کیل سوییچ، وقتی اینترنت را بسته است">

</div>

<div dir="rtl">

## امکانات

- **سایت‌های ایرانی بدون VPN:** همه‌ی دامنه‌های `.ir`، سایت‌های ایرانی با دامنه‌های دیگر و سرورهای داخل ایران، خودکار و بدون تنظیم.
- **کیل سوییچ:** اگر VPN قطع شود یا کار نکند، اینترنت بسته می‌ماند تا IP اصلی لو نرود.
- **مسیرها:** زنده نشان می‌دهد هر سایت مستقیم رفته یا از VPN، و با یک دکمه مسیرش عوض می‌شود.
- **کانفیگ:** لینک ساب، VLESS، VMess، Trojan، Shadowsocks، Hysteria2 و QR.
- **سرورها:** پینگ همه با یک دکمه و انتخاب خودکار سریع‌ترین.
- **اندروید:** برنامه‌های دلخواه بیرون از VPN، و کاشی تنظیمات سریع.

## نصب

| دستگاه | فایل |
|---|---|
| ویندوز ۶۴ بیتی | `SpecialVPN-Setup-‹نسخه›.exe` |
| بیشتر گوشی‌های اندروید | `SpecialVPN-‹نسخه›-arm64-v8a.apk` |
| گوشی‌های قدیمی اندروید | `SpecialVPN-‹نسخه›-armeabi-v7a.apk` |

بعد از نصب، از صفحه‌ی «سرورها» لینک ساب یا کانفیگ خودتان را اضافه کنید. هیچ کانفیگی داخل برنامه نیست.

فایل ویندوز امضای دیجیتال ندارد و ویندوز هنگام نصب هشدار «ناشر ناشناس» می‌دهد.

## خوب است بدانید

- سایت‌هایی که مستقیم باز می‌شوند و برنامه‌های بیرون از VPN، IP اصلی شما را می‌بینند؛ حتی با کیل سوییچ.
- کانفیگ‌های VLESS و Trojan بدون TLS یا Reality کار نمی‌کنند، چون هسته‌ی جدید Xray آن‌ها را قبول نمی‌کند.

<details>
<summary><b>برای توسعه</b></summary>

### ساختار

| پوشه | کار |
|---|---|
| `src/core` | خواندن لینک و ساب، ساخت کانفیگ Xray و قانون‌های ایران. بین هر دو نسخه مشترک است. |
| `src/ui` | رابط کاربری مشترک (Preact) |
| `electron` | پوسته‌ی ویندوز: اجرای هسته، پروکسی سیستم، آیکون کنار ساعت |
| `android` | پوسته‌ی اندروید: `VpnService`، کاشی تنظیمات سریع، فهرست برنامه‌ها |
| `tests` | تست‌ها |

### ساخت

خروجی‌ها در `release/` قرار می‌گیرند. ابزارها و فایل‌های میانی در `%USERPROFILE%\.spicialvpn-tools` هستند تا OneDrive آن‌ها را سینک نکند.

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Target win
```

```powershell
powershell -ExecutionPolicy Bypass -File scripts\build.ps1 -Target android
```

ساخت اندروید به `dl.google.com` نیاز دارد؛ اگر بسته بود، گردش‌کار `android` در GitHub همان APK را بدون امضا می‌سازد. از پوشه‌ی `keystore` در مسیر بالا نسخه‌ی پشتیبان بگیرید: بدون آن کلید، نسخه‌های بعدی روی نسخه‌ی نصب‌شده نصب نمی‌شوند.

### تست

- `node --test tests/core.test.ts`: خواندن لینک‌ها و قانون‌ها
- `node tests/e2e.mjs <پوشه‌ی xray>`: مسیر هر سایت با هسته‌ی واقعی
- `node tests/app.mjs <فایل exe>`: خود برنامه‌ی ویندوز، از افزودن سرور تا بازیابی بعد از کرش
- گردش‌کار `windows` در GitHub (دستی): برنامه را روی یک ویندوز خالی نصب می‌کند و با کشتن هسته و برنامه دنبال نشت IP می‌گردد (`tests/killswitch.mjs`). این تست اینترنت دستگاه را قطع می‌کند و روی کامپیوتر شخصی اجرا نمی‌شود.
- گردش‌کار `android` در GitHub: با هر push، APK بدون امضا می‌سازد. تست روی گوشی مجازی فقط با اجرای دستی انجام می‌شود.

### کیل سوییچ

- **ویندوز:** فیلترهای WFP در `electron/block.ts`. فقط `xray.exe` برنامه به اینترنت راه دارد. فیلترها بعد از کرش یا بسته شدن برنامه هم می‌مانند و با ری‌استارت ویندوز، خاموش کردن کیل سوییچ یا حذف برنامه پاک می‌شوند. راه اضطراری: اجرای `"Special VPN.exe" --unblock` با دسترسی مدیر.
- **اندروید:** تونل بدون هسته باز می‌ماند. اگر سیستم خود برنامه را ببندد، فقط گزینه‌ی «مسدود کردن اتصال بدون VPN» اندروید جلوی نشت را می‌گیرد.

### به‌روزرسانی هسته و لیست ایران

`scripts/fetch.sh <پوشه‌ی dl>` آخرین نسخه‌ها را می‌گیرد و checksum آن‌ها را بررسی می‌کند. بعد لیست‌ها با `node scripts/trim-geo.mjs <dl> <geo>` کوچک می‌شوند.

عکس‌های این صفحه با `node scripts/shots.mjs <dist/ui> docs` از داده‌ی نمایشی ساخته می‌شوند.

</details>

## منابع

این برنامه روی کار این پروژه‌ها ساخته شده است و هر کدام مجوز خودش را دارد:

| پروژه | مجوز |
|---|---|
| [Xray-core](https://github.com/XTLS/Xray-core) | MPL-2.0 |
| [AndroidLibXrayLite](https://github.com/2dust/AndroidLibXrayLite) | LGPL-3.0 |
| [Iran-v2ray-rules](https://github.com/Chocolate4U/Iran-v2ray-rules) | GPL-3.0 |
| [Vazirmatn](https://github.com/rastikerdar/vazirmatn) | OFL-1.1 |
| [Wintun](https://www.wintun.net) و [Lucide](https://lucide.dev) | در سایت هر پروژه |

</div>
