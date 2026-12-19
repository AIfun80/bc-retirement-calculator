# BC Early Retirement Couples Optimizer

Offline, single-file web application for modeling BC early-retirement couples decumulation, CPP/OAS timing, DB pensions, RRSP/RRIF/Spousal RRSP, TFSA/RRSP contribution caps with cash-funded Margin / Non-Registered overflow, Cash Wedge vs. Wealthsimple Standby Portfolio LOC, and Monte Carlo sequence-of-returns stress testing.

## Privacy & Security
- **100% client-side execution:** All calculations run locally in your browser.
- **Strict Content-Security-Policy:** `connect-src 'none'` prevents the app from sending any financial data to GitHub or any third-party server.
- **Local browser auto-save:** Changes auto-save in your browser's `localStorage` only.
- **In-place file Save/Open:** On desktop Chrome/Edge, **Open** links a single `.json` file (e.g., inside your synced Google Drive folder) and **Save** overwrites it in place instead of cluttering Downloads. Other browsers fall back seamlessly to standard JSON download/upload.
- **Private scenarios excluded from Git:** `.gitignore` ignores all `*.json` files except `package.json` and `package-lock.json`, plus `*.csv`, `Old Versions/`, `*.bak`, `*.enc`, and `.env*`.

## Running Locally
Open `bc-early-retirement-optimizer-v8.html` directly in any modern browser, or serve the folder locally.

## Running Tests
```powershell
npm test
```

## Publishing Safely to GitHub Pages
1. Initialize or check your Git repository and run `git status`.
2. **Verify no personal `.json` scenario files or `.csv` exports appear** in `git status` before committing.
3. Push to GitHub, then open **Settings &rarr; Pages**, select your branch and root folder (`/`), and save.
4. `index.html` automatically redirects to `bc-early-retirement-optimizer-v8.html`, and `.nojekyll` disables Jekyll processing.
