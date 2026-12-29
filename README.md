# Vola Store || Payment — payment invoices with Ziina

**Made by mste**

A Discord bot that makes a payment invoice (photo with the price + **Pay Now** button) when a staff member
uses `/pay` **or just writes a price in chat** like `#50`, `100 SAR` or `30 AED`.

---

## 1. Commands

### Slash commands (staff role only)

| Command | What it does | Example |
|---|---|---|
| `/pay amount [discount]` | Makes the invoice | `/pay amount:50` · `/pay amount:100 SAR` · `/pay amount:200 AED discount:10` |
| `/discount amount percent` | Only calculates a discount | `/discount amount:100 percent:15` |
| `/help` | Shows all commands | `/help` |

### Write the price in chat (staff role only)

Any price works — 10, 100, 1,500, 12.50 … (from 0.01 up to `MAX_AMOUNT`, default 100,000).

| You write | Bot makes an invoice for |
|---|---|
| `#30` · `#100` · `#250` | that amount in **AED** |
| `#30 AED` · `30 AED` · `30AED` · `AED 30` | AED |
| `#30SR` · `30SR` · `#30 SAR` · `100 SAR` · `SAR 100` | **SAR** (Saudi riyal) |
| `#1,250.50 aed` · `12.5 aed` | decimals and thousands are fine |
| `٣٠ درهم` · `٥٠٠ ريال` | Arabic digits and words are fine |
| `ok #40 thanks` · `price is 75 sr please` | the price can be inside a sentence |

* If a message has more than one price, the **first one** is used.
* A lone number with no `#` and no AED/SAR (like `100`) is **ignored** in chat — only `/pay` accepts it.
* The bot stays silent for people without the staff role, and for bots / DMs / other servers.
* Price too big (more than `MAX_AMOUNT`)? The bot reacts with ⚠️.

**The invoice:** blue stripe + title + `Final Amount` text + a short line for the customer + the photo with the price +
the time + the **Pay Now** button. The text and the photo
show **exactly the currency you wrote** — write SAR and you see SAR only, write AED and you see AED only
(no second currency line, no rate line). When you use a discount, the bot also writes the discount and the original price.

**SAR and the Ziina link:** Ziina takes AED only, so the **Pay Now** link carries **the same number you wrote**
(`20.99 SAR` → Ziina opens with 20.99; `20.99 AED` → 20.99). No exchange difference.
If you ever want the official rate instead, set the variable `SAR_TO_AED` to `0.9793` (default is `1`).

---

## 2. Settings (Railway → your service → **Variables**)

| Variable | What to put | Where to find it |
|---|---|---|
| `TOKEN` | the bot token | Developer Portal → your app → **Bot** → Reset Token |
| `CLIENT_ID` | Application ID | Developer Portal → **General Information** |
| `GUILD_ID` | your server ID | Discord → Settings → Advanced → Developer Mode ON → right-click server → Copy Server ID |
| `REQUIRED_ROLE_ID` | staff role ID | Server Settings → Roles → right-click role → Copy Role ID |
| `ZIINA_LINK` | your Ziina link | e.g. `https://pay.ziina.com/yourname` |
| `THUMBNAIL_URL` | small picture in the invoice corner (optional) | any image link |
| `FOOTER_TEXT` | text at the bottom of the invoice | default `© VOLA PAY` |
| `INVOICE_DESIGN` | look of the Payment photo (optional) | `banner` (default) · `glass` · `classic` — see section 4 |
| `SAR_TO_AED` | AED value of 1 SAR for the Pay Now link (optional) | default `1` (same number) |
| `MAX_AMOUNT` | biggest price allowed (optional) | default `100000` |

**Keep the token secret.** Never put it on GitHub. On Railway it goes in Variables only.
The Developer Portal must have **Message Content Intent = ON** (Bot → Privileged Gateway Intents → Save),
otherwise the bot cannot read the prices written in chat.

---

## 3. Put it on Railway

### Way A — GitHub (easiest)
1. Put these files in a **private** GitHub repository (do **not** upload `config.txt` or `node_modules`).
2. Railway → your project → **New** → **GitHub Repo** → pick the repository.
3. Open the new service → **Variables** → add the variables from the table above.
4. It builds and starts by itself (`npm start`). In **Deployments → View logs** you should see
   `Success: <bot name> Is Now Online!` and `Commands Loaded Successfully!`.
5. Invite the bot to your server (one time): open this link and press **Authorize**
   `https://discord.com/oauth2/authorize?client_id=1566812252340752556&scope=bot%20applications.commands&permissions=117824`
   (if the bot is not in the server yet when it starts, the slash commands load by themselves as soon as it joins).

### Way B — Railway CLI (commands)
```
npm install -g @railway/cli
railway login
railway link -p 929113ae-a199-466b-ac15-41f297c0e10d
railway up
```
Then add the Variables in the Railway dashboard (step 3 above).

### Run on your own PC instead
```
npm install
npm start
```
(or double-click `start.bat`). Copy `config.example.txt` to `config.txt` and fill it in.
Railway Variables always win over `config.txt`.

---

## 4. The Payment photo

The bot writes the price on a photo, in big white letters (Poppins Bold) with the small light-blue **AED / SAR** next to it.
Choose the look with the variable **`INVOICE_DESIGN`** (Railway → Variables → New Variable → then **Deploy**):

| `INVOICE_DESIGN` | Look |
|---|---|
| `banner` (default) | blue banner with the Vola "V", the price big on the left |
| `glass` | glass card, the price in the middle |
| `classic` | the first photo with the word "Payment" and a glass price box under it |

Long prices (like `100,000.00`) shrink by themselves so they always fit.

Every design is one picture in this folder (`template-banner.png`, `template-glass.png`, `payment-template.png`, all 1536 × 1024)
and one block in `designs.js` that says where the price goes. To add your own photo: put a 1536 × 1024 PNG here and copy
one block in `designs.js`, then change the numbers (`x`, `cy`, `maxWidth`, `numberScale` ...) until the price sits where you want.
`invoiceImage.js` only draws, it needs no change.

The bot profile picture and banner are in `profile-images/` (set them in the Developer Portal → Bot).

## 5. Tests

```
npm test
```
Checks the price reader (all the examples above), the money maths, the photo maker and the bot's replies.

---

## بالعربي (ملخص)

* اكتب السعر في أي روم (للستاف فقط): `#50` أو `50 AED` أو `100 SAR` أو `#30SR` — أي مبلغ (10، 100، 1000 أو أكثر) والبوت يسوي الفاتورة ويكتب السعر على الصورة.
* `#` بدون عملة = درهم. `SR` / `SAR` = ريال سعودي، ورابط الدفع يفتح على نفس الرقم اللي كتبته بدون أي فرق (20.99 ريال ← 20.99).
* الأوامر: `/pay` و `/discount` و `/help`.
* شكل الصورة: من Railway ← Variables أضف `INVOICE_DESIGN` بقيمة `banner` (البنر الأزرق، الافتراضي) أو `glass` (الكارد الزجاجي) أو `classic` (الأول) ثم Deploy.
* على Railway: أضف المتغيرات (`TOKEN`, `CLIENT_ID`, `GUILD_ID`, `REQUIRED_ROLE_ID`, `ZIINA_LINK`) في **Variables**.
* لازم تفعّل **Message Content Intent** من Developer Portal.

---

Credits: letters are Poppins Bold (SIL Open Font License 1.1). Bot by mste.

---

## 6. Store part: ticket -> buy button -> payment screenshot -> automatic delivery

**The flow (nobody has to press anything)**
1. A customer opens a ticket (a channel whose name starts with `TICKET_PREFIX`). The bot welcomes him and shows buttons: **🛒 Nitro — 18.99 AED**, **🛒 Nitro Promo — 9.99 AED**.
2. He presses one. The bot makes his invoice (with **Pay Now**).
3. He pays, then sends a **screenshot of the payment page** in the ticket (the page must show the date and time).
4. The AI (Gemini, or Groq if Gemini is busy) reads the screenshot. The bot checks:
   receiver = `PAYMENT_RECEIVER` · amount = the invoice price · amount + fees = total · currency · time is after the invoice and not older than `PROOF_MAX_AGE_MIN` · the page is on ziina.com · no signs of editing · the payment (receiver + total + exact second) and, only with `DUPLICATE_CHECK=true` (default `false`), the picture was never used before.
5. Everything matches -> the gift link goes to the customer (private message, or in the ticket if his DMs are closed), the invoice turns green, **you get a private message with the screenshot**, and the customer is mentioned in the admins' room.
6. Something does not match -> nothing is delivered. The customer is told what to fix; if it looks like cheating, or the AI is down, or it is a screenshot from the Ziina app, the staff get the screenshot and press **✅ تأكيد الدفع** under the invoice if the money really arrived.

**Two kinds of Ziina screenshots**
- *Web page after paying with Pay Now* (pay.ziina.com): has date and time -> checked and delivered automatically.
- *App screen "Money sent!"*: has NO date/time. With `APP_AUTO_CONFIRM=true` (default) it is delivered automatically when receiver and amount match (the phone status bar is needed only when `DUPLICATE_CHECK=true`). Set `false` to send these to staff.

**Be careful:** a screenshot proves nothing by itself. The AI catches careless edits, but a careful forgery can pass. That is why every automatic sale sends you the screenshot, so you can compare it with the Ziina app. `AUTO_MAX_AMOUNT` can send big amounts to staff.

**Inventory and prices (staff only, answers are private)**
`/stock add item:Nitro codes:<link1> <link2> ...` · `/stock price item:Nitro amount:18.99` · `/stock list` · `/stock remove item:Nitro`
An item gets a buy button only when it has a price AND at least one link in stock.

**Test without paying:** `/checkproof image:<screenshot> amount:18.99` shows what the AI read and whether it would pass. Nothing is delivered.

**Staff can still make invoices by hand:** `#50 nitro` or `/pay amount:50 item:nitro buyer:@customer`, and confirm with the green button.

**Variables (Railway -> Variables)**
| Name | What |
|---|---|
| `OWNER_ID` | your Discord ID (private message after each sale) |
| `ADMIN_CHANNEL_ID` | the admins' room |
| `PAYMENT_RECEIVER` | the name on the Ziina page, e.g. `Mn9or` (without it the automatic check is OFF) |
| `GEMINI_API_KEYS` | Gemini keys, separated by commas |
| `GROQ_API_KEYS` | Groq keys (backup) |
| `DATA_DIR` | `/data` (see below) |
| `TICKET_PREFIX` | default `ticket` |
| `PAYMENT_TZ_OFFSET` | default `4` (UAE). If good payments are rejected for time, change this |
| `PROOF_MAX_AGE_MIN` | default `30` |
| `PAYMENT_EXTRA_TZ_OFFSETS` | default `3` (Saudi), `none` = UAE clock only. A time that fits no clock goes to staff, it is not rejected |
| `ORDER_START_NUMBER` | default `100`: ticket numbers never go below this |
| `STORE_URL` | optional website link: adds a "المتجر بالموقع" button under the store panel (banner = `store-banner.png`) |
| `BUYER_ROLE_ID` | role given after a purchase. The bot needs **Manage Roles** and its role must be above this one |
| `DAILY_REPORT_TIME` | daily sales report to the owners, UAE time (default `23:59`) |
| `AUTO_MAX_AMOUNT` | default `0` = no limit |
| `GEMINI_MODELS` / `GROQ_MODELS` | only if a model name stops working |

Gemini's limit is per Google *project*, not per key: make each extra key in a different project, otherwise they share one limit.

**IMPORTANT - Railway:** the inventory, orders and used payments are saved in `DATA_DIR/store.json`. Railway wipes files on every deploy unless you add a **Volume**
(service -> Settings -> Volumes -> mount path `/data`) and set `DATA_DIR=/data`. Without it the gift links disappear on the next deploy.
