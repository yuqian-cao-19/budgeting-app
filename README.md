# Budget

A simple monthly expense tracker that installs on iPhone and Android as a home-screen app.
Your data never leaves the phone: no account, no server, and it costs nothing.

App is live at `https://yuqian-cao-19.github.io/budgeting-app/`.

The repo is public, but it holds only the app's code. Your expenses stay on your phone.

## Install it on your phone

- **iPhone:** Open the URL in **Safari**, tap the **Share** button, then **Add to Home Screen**.
- **Android:** Open the URL in **Chrome**, tap the **⋮** menu, then **Install app** (or **Add to Home screen**).

Always open the app from its home-screen icon. On iPhone, the icon and Safari keep separate data.

## Import from Chase

1. On chase.com, open your card's activity, choose **Download account activity**, and pick the **CSV** file type. Pick any date range; overlapping ranges are fine.
2. In the app, go to **Settings → Import from Chase** and select the file.
3. Review the list. Each charge gets a suggested category, which you can change. You can also mark a charge **Split ½**, or uncheck charges you don't want.

How the import handles charges:

- Nothing is hidden. Skipped charges are listed in a collapsed **Skipped** section at the bottom, each with the reason it was skipped:
  - **Already imported** or **Before your history starts:** shown greyed out. They can't be added, because that would double-count them or put them outside the months the app tracks.
  - **You unchecked this in an earlier import** or **Payment or deposit:** tick it (and pick a category) to add it anyway. A payment or deposit is added as a refund.
- Importing the same dates twice is safe, because already-imported charges never come in again.
- Returns are added as refunds, which reduce your spending.
- Charges that match an expense you entered by hand (same amount, within 2 days) are flagged and left unchecked, so they aren't counted twice.
- "Bills & Utilities" charges are left unchecked, because your fixed bills already count them.
- The app remembers the category you pick for each merchant and uses it next time.

The file is read on your phone and never uploaded anywhere.

## Monthly budget sources

In **Settings → Monthly budget**, list where your budget comes from, e.g. **Salary** $3,500 and **Side job** $650. Tap **+ Add another source** for more, or **×** to remove one. The total is your monthly budget, and changes apply to this month and every month after. Tap **Budget** on Home to see the sources for the month you're viewing.

## Extra income (bonus, side income)

Got a bonus or earned extra one month? On Home, tap **Budget** (in the Budget / Fixed / Spent card), then **+ Add extra income**, and enter the amount and what it's from. It's added to that month only:

- The Budget column shows the new total with the extra underneath (e.g. **$4,500**, **+$500**), and the line under the big number shows it too: `4,000 + 500 − 1,800 − 200`.
- Whatever's left at the end of the month rolls into next month's budget, like any leftover (or move it into a savings fund when you close out the month).
- It works for past months too: go back with the month arrows on Home. The month's History page lists its extra income, and you tap an entry to edit or delete it.
- Your regular monthly budget in Settings doesn't change.

## Savings

The **Savings** tab holds your savings funds, like an emergency fund, travel or stocks. Each fund has one balance, an optional goal, and either or both of these monthly amounts:

- **🔁 Automatic (fixed):** a transfer that happens on its own, e.g. $300 a month into stocks. It's added to the balance on the 1st of each month, starting the month after you set it. It doesn't change Left to spend, because your budget is already after it.
- **🎯 From leftovers (flexible):** a target you aim to save at the end of the month, e.g. another $200 into stocks. It's set aside from **Left to spend** on Home. The small line under the big number shows what's actually left before savings.

How it works:
- **One fund per name.** A fund like "Stocks" can have both amounts, e.g. $300 automatic plus $200 from leftovers, so everything goes into one shared balance. Two funds can't have the same name. Funds with the same name from an earlier version were merged automatically.
- **Closing out a month:** when a new month starts, the app asks how much of last month's leftovers you moved into each fund that has a leftover target, pre-filled with each target. Whatever you don't move rolls into the new month. Tap **Later** to skip for now; a banner on Home stays until you close it out.
- **Goals:** each fund shows months to its goal on your plan (automatic + target) and at your actual pace (automatic + your average leftover deposits over the last 12 months). A month you saved nothing counts toward that average.
- **Editing a balance:** change a fund's balance to record a withdrawal (e.g. you spent part of your travel fund) or a correction. This doesn't affect your budget or your saving pace.
- **🪣 Gets whatever's left:** turn this on for one fund (e.g. Stocks) and the close-out pre-fills it with whatever's left after your targets. It doesn't need a target. Every fund is listed at close-out, so you can also move money into a fund without a target.
- **Fixing a past close-out:** on a month's History page, tap **Edit what moved from leftovers** in the Savings card. Change the amounts, and the fund balances and the rollover update.
- **Looking back:** tap a month in History to see its **Savings** card: what went into each fund that month (from leftovers and automatic), how much was left before savings, and how much rolled into the next month. Tap a fund on the Savings tab to see its history, month by month.
- **☆ Show on Home:** tap the star on a fund to list it on the Home screen. Tap it again to hide it.

Fund balances are kept indefinitely. Only their month-by-month history is trimmed to the last 12 months.

## Settle up with your partner

If you both use the app, it can work out who owes whom at the end of the month. Only the person who paid logs a shared expense. When adding one, pick **Who's it for?**:

- **Me** (the default): all yours.
- **Split 50/50:** half counts for you, and your partner owes the other half.
- **Custom:** enter your share, and your partner owes the rest. Use it for uneven splits.
- **All Will:** counts $0 for you, and Will owes all of it. Use it when you buy something for them.

Always enter the full amount you paid, so it matches your bank statement. Your partner's phone counts what they owe as their spending. Both phones need the latest version for uneven splits; if your partner's is older, the settle screen tells you to update it first, because an older version reads every shared charge as 50/50.

1. Both of you open **History → Settle up** and pick the month.
2. One phone taps **Show my code**. The other taps **Scan partner's code** and points the camera at it. Then swap, so both phones see the result.
3. You'll see the total, e.g. "Will owes you $10.00", plus every split expense from both of you so you can check it.
4. Tap **Mark as settled** to save it. If split expenses for that month change afterwards, the app tells you to settle again.

Settled months get a **Settled** tag in the History list. The **Settle-ups** log on the History tab lists every settlement, like "September 2026 · Will paid you · $17.50". Tap one to see the full breakdown from that day: both people's split expenses, each half, and the total.

Apart? Tap **Send as a link** and share it through Messages or WhatsApp. The other person copies it and uses **Paste a code** in the app. On iPhone, a link tapped in Messages opens Safari, which keeps separate data from the home-screen app, so the page shows a **Copy code** button to paste into the app.

The code holds only that month's split expenses (date, amount, category, note) and goes straight from one phone to the other. QR codes are drawn and read by two small open-source libraries in `lib/`.

## Partner sync: settle up without meeting

Both phones upload their split expenses to a **private** GitHub repo. Once you've both uploaded a month, either of you taps **Settle**, and the settle-up log shows up on both phones.

How it works day to day:
- **Uploading is automatic.** The app uploads your split expenses when you open it, if they changed. You can also tap **Upload** on the Settle up screen.
- **History → Settle up** shows whether each of you has uploaded the month. When you both have, **Settle October** works on either phone.
- **Mark settled** saves one settlement file to the repo. The other phone picks it up the next time it opens, and the log appears there too, from that person's side ("You paid Rain $10").
- **Changes after settling are caught.** If split expenses change later, both phones flag that the month needs settling again.
- **QR codes still work** for settling in person, under **Settle in person with a QR code**.
- **Your partner's split expenses count as your spending.** Only the person who paid logs a split expense, so the app adds your half of your partner's (from their latest upload) to **Spent**, which lowers **Left to spend**. The same goes for History, the end-of-month close-out, the rollover into next month, and the widget. A card under Budget / Fixed / Spent shows **Will's splits** (your half), who owes whom this month (after settling, only what's changed since), and when it was last **Updated**, with Will's upload time underneath. Tap the card to refresh.
- **Their categories map to yours.** Your half of each of Will's split charges counts toward one of your categories, so **By category** shows your full spending, e.g. your $50 of dining plus your $12.50 half of his $25 dinner = $62.50. A category with the same name as one of yours (like Dining) matches on its own. Others (like Gaming) show as "tap to match" until you pick one of yours, and settling asks you to match any that are left. The app remembers each match for every month. Change them under **Settings → Partner's categories**, for example after adding your own Gaming category.
- **Tap a category** under **By category** (on Home or a month's page) to see every charge in it that month, newest first: yours and your half of your partner's matched ones, with the total, its share of your spending, and last month's total for comparison. Tap one of yours to edit it, then you're back at the list.
- **Tap a month in History** to see its page: Spent and Left over, spending by category, your charges, and a **Split charges** section with both people's split charges.

What goes in the repo: `months/<month>/<phone id>.json` (each person's split expenses for the month) and `settlements/<month>.json`. Nothing else from the app is uploaded.

### One-time setup (about 5 minutes)

1. **Create a private repo.** On github.com, click **New repository**, name it `budget-sync`, choose **Private**, and click **Create repository**.
2. **Create a token** that can only touch that repo:
   - Go to **Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token**.
   - Name it `Budget app`. Set **Expiration** to the longest allowed (GitHub caps it at a year).
   - Under **Repository access**, choose **Only select repositories**, then **budget-sync**.
   - Under **Permissions → Repository permissions**, set **Contents** to **Read and write**.
   - Click **Generate token** and copy it. GitHub shows it only once.
3. **On each phone,** open **Settings → Partner sync**. Enter your name, your **partner's name** (exactly as they entered theirs, though capitals don't matter), the repo (`yuqian-cao-19/budget-sync`), and the token, then tap **Save and test**. It should say **Connected**. You can both use the same token.

Which upload counts as your partner's: the app ignores your own uploads (this phone's, plus any older ones under your name, such as from before a reinstall), keeps only uploads under your partner's name, and uses the most recent. Leave the partner's name blank and it uses the most recent upload that isn't yours. Setting it means stray test files can't get mixed in.

When the token expires, make a new one the same way and paste it into both phones.

**Keep in mind:** the token can read and change the files in that one repo, and nothing else. It's stored only on each phone, never in backups or settle-up codes. If a phone is lost, delete the token on GitHub (same page) and make a new one. Keep the repo **private**, since it holds your split expenses. The app warns you if it isn't.

## Backup and restore

Your data lives in the browser's storage on each phone. Clearing the browser's data, reinstalling the app, or losing the phone erases it, so keep backups.

- **Settings → Backup → Back up now** saves everything to one file, always named `budget-app-backup.json`.
  - **Android (Chrome):** tap **Choose a backup file** once and pick a spot, like Downloads or Google Drive. Every backup after that updates that same file. If your Chrome doesn't offer this, backups go to Downloads, where Chrome adds (1), (2) and so on to repeat names.
  - **iPhone:** the share sheet opens. Choose **Save to Files** and the same iCloud Drive folder each time. Files asks about the existing backup, and you tap **Replace** to update it. iPhones don't let web apps overwrite files without that tap.
- **Reminders:** when you open the app with changes that aren't backed up, a one-tap banner appears on Home. Change this to **Weekly** or **Off** in Settings.
- **Automatic (Android):** turn on **Back up automatically**. With a backup file chosen, the app updates it each time you open the app and something changed. Without one, it saves to Downloads at most once a day. iPhone gets the reminder banner instead.
- **Restore:** **Settings → Backup → Restore from a backup**, then pick the file. On an empty phone, Home also shows **Restore from a backup**. Restoring replaces everything on that phone with the backup.

## Good to know

- Data lives in the app's local storage on each phone. Two phones won't sync with each other.
- Deleting the home-screen app, or clearing website data in your browser settings, erases your expenses.
- Data older than 12 months is deleted automatically. The money it rolled over is still counted.
- Works offline once installed.
- **Settings → Appearance:** dark (the default), light, or match your phone's setting.
- The font is [Figtree](https://fonts.google.com/specimen/Figtree) (free, SIL Open Font License), stored in `fonts/figtree.woff2` so it works offline.

## Updating the app later

Upload the changed files to the repo again. Also bump the `CACHE` value in `sw.js` (for example `budget-v2` → `budget-v3`) so phones download the new version. The update shows up the second time you open the app.

## Android app (with a home-screen widget)

The same web app also ships as a real Android app, built with [Capacitor](https://capacitorjs.com). It adds:

- **Storage that's separate from Chrome.** Clearing Chrome or using another browser doesn't touch it. Uninstalling the app does, so backups still matter.
- **A home-screen widget in three sizes.** Pick one in the widget picker under **Budget**:
  - **1×1:** Left to spend.
  - **2×1:** Left to spend and the last expense.
  - **3×1:** Left to spend with **Savings** and Spent. Savings is how much of your savings targets you can still put aside: what's left after bills and spending, up to the targets. Overspending lowers it to $0 before Left to spend goes negative. Settings → **Home-screen widget** can add ~$/day and days left.

  Widgets update whenever the app saves, refresh daily for anything date-based ("Today", ~$/day, a new month), and scale their text up when you make them bigger.
- **Automatic backups** to `Documents/budget-app-backup.json`. One file, updated each time you open the app if anything changed. It stays even if the app is deleted.

How it's laid out: the web app stays in the repo root (GitHub Pages serves it as before). `android/` is the Android project, including the widget (`android/app/src/main/java/.../BudgetWidget.java`). `scripts/copy-web.mjs` copies the web files into the Android app at build time.

### Build it

Needs Node.js, Android Studio (for the Android SDK), and Java 21. Then:

```bash
npm install
npm run apk
```

The app file ends up at `android/app/build/outputs/apk/release/app-release.apk`.

### Install or update it on the phone

1. Send the `.apk` file to the phone (Google Drive, email, or USB).
2. Tap it. The first time, Android asks to allow installs from that app (Files, Chrome or Drive). Allow it.
3. Updates: build a new `.apk` and install it the same way. Android asks "Update this app?" and keeps the data.

**Moving from the web app:** in the web app, **Back up now**. Install the Android app, then **Restore from a backup** and pick that file.

### The signing key: don't lose it

Every update must be signed with the same key, or Android won't install it over the existing app. You'd have to uninstall, which erases the data. The key is **not** in the repo. It lives in `~/budget-app-signing/` (`budget-release.jks` plus `keystore.properties` with its password). Back up that folder somewhere safe, like a password manager or an encrypted drive.

## Run locally

```bash
python3 -m http.server 8765 --directory ~/Documents/budget-app
```

Then open http://localhost:8765. Offline caching is turned off on localhost, so you always see your latest edits.
