# 7. PointWise on your phone (iPhone and Android), for free

PointWise runs on your phone as an app on the Home Screen, with its own icon and notifications, without an app store and without paying anything. It is the same PointWise as in the browser: nothing to update on the phone, and your data stays on your own server.

What it takes:

- **The free Tailscale app** on the server and on each phone. It is a private network between your own devices: the phone reaches PointWise from anywhere, and nobody on the internet can.
- **One command on the server** to give PointWise a secure `https://` address on that private network. Phones only install web apps and allow notifications on `https://` addresses.

Time: 15 minutes for the server, 3 minutes per phone.

```
Phone (Tailscale app)  ──private, encrypted──►  your server (Tailscale)  ──►  PointWise
     https://home-server.tailXXXX.ts.net
```

## Why not Cloudflare, an app store or sideloading?

| Option | Why it is not used |
|---|---|
| Cloudflare hosting or Cloudflare Tunnel | your card data would pass through, or be stored at, a third party |
| App Store / Google Play | $99 a year (Apple) or a $25 fee (Google) |
| Sideloading (AltStore, SideStore, Xcode with a free Apple ID) | the app stops opening after 7 days and must be reinstalled every week, on every phone |
| Rewriting the app for React Native / Expo | a second app to build and keep up to date, for no gain here |

## Part 1: The server (once)

### 1. Install Tailscale and sign in

| Server | How |
|---|---|
| Linux | `curl -fsSL https://tailscale.com/install.sh \| sh`, then `sudo tailscale up` and open the link it prints |
| Mac | install Tailscale from [tailscale.com/download](https://tailscale.com/download) and sign in from its menu-bar icon |
| Windows | install Tailscale for Windows from [tailscale.com/download](https://tailscale.com/download) and sign in. The PointWise scripts run in WSL (guide 5) and use Windows' `tailscale.exe` from there; if they say Tailscale was not found, run them with the name set by hand: `PW_TS_NAME=your-pc.tailXXXX.ts.net bash deploy/tailscale.sh`, and run the `tailscale serve` command it prints in PowerShell |

Sign in with the account you want to own the private network (your *tailnet*), for example your own Google or Apple account.

### 2. Turn on secure addresses

In the [Tailscale admin console](https://login.tailscale.com/admin/dns), **DNS** page:

1. **MagicDNS**: turn it on (gives each device a name).
2. **HTTPS Certificates**: choose **Enable HTTPS**.

> The server's name (for example `home-server.tail1234.ts.net`) appears in public certificate logs, as with any HTTPS certificate. Only the name: the server itself stays unreachable from the internet. Rename the machine in the admin console first if you would rather the name said nothing about you.

### 3. Point PointWise at it

**A new install:**

```bash
bash deploy/install.sh --tailscale --admin-email you@example.com
```

**PointWise is already installed:**

```bash
bash deploy/tailscale.sh
```

Either one:

- reads this machine's Tailscale name and sets the address to `https://<name>.tailXXXX.ts.net`,
- keeps PointWise's own ports on this machine only (your Wi-Fi and the internet can no longer reach it directly; only Tailscale can),
- creates the keys for push notifications if there are none yet,
- restarts PointWise and turns on Tailscale's HTTPS in front of it (`tailscale serve`). On Linux this step needs `sudo`; if the script cannot do it, it prints the one command to run.

At the end it prints the address. Open it in a browser on the server, or on any device signed in to your tailnet, and sign in as usual.

**To go back** to the address you had before: `bash deploy/tailscale.sh --off`.

## Part 2: Each phone

### 1. Join the private network

1. Install **Tailscale** from the App Store or Google Play (free).
2. Sign in. For your own phone, use the same account as the server. For a family member, either:
   - **invite them** to your tailnet (admin console, **Users**, **Invite users**), and they sign in with their own account. The free plan covers a household; check the current user limit on [tailscale.com/pricing](https://tailscale.com/pricing), or
   - **share just the server** with them (admin console, **Machines**, the server's **…** menu, **Share**): they keep their own free tailnet and see only that one machine.
3. Leave Tailscale connected. It can stay on all the time; it only carries traffic for your own devices.

### 2. Open PointWise and add it to the Home Screen

Open the `https://….ts.net` address in the phone's browser and sign in.

PointWise offers this itself: the Dashboard (or a member's **My view**) shows a **Use PointWise as an app** card with an **Install PointWise** button where the browser can install it (Chrome on Android), or the steps below on iPhone and iPad. **Not now** hides it for 30 days; it disappears for good once PointWise runs from the Home Screen.

**iPhone (Safari):**

1. Tap the **Share** button.
2. Tap **Add to Home Screen**. On iOS 26 and later, keep **Open as Web App** on.
3. Tap **Add**, then open PointWise from its new icon (not from Safari) from now on.

**Android (Chrome):**

1. Tap the **⋮** menu.
2. Tap **Install app** (or **Add to Home screen**), then **Install**.

### 3. Turn on notifications

In the app opened **from its Home Screen icon**: **Settings**, **Notifications**, tick **Push benefit alerts to this browser**, and allow notifications when the phone asks. (A household member with their own sign-in finds the same switch in their own **Settings**.)

- **iPhone:** needs iOS 16.4 or later, and only works in the app opened from the Home Screen, not in a Safari tab.
- **Android:** works in Chrome and in the installed app.

Each phone and browser subscribes separately: turn it on on each device you want alerts on.

On an iPhone where PointWise is still open in Safari, this switch is replaced by a note saying how to add it to the Home Screen first.

The app's icon shows the number of unread notifications (iPhone with iOS 16.4 or later, and Android), and it clears as you read them.

## Share a statement to PointWise (Android)

Once PointWise is installed on an Android phone, it appears in the **Share** menu for PDF statements and CSV exports. Open the statement in your bank's app, your files or an e-mail, tap **Share**, then **PointWise**.

- PointWise opens **Spending** with the statement in **Import all your statements**, already matched to its card when the statement (or the CSV file name) shows the card's last digits. Nothing is sent until you choose **Import**.
- Several statements can be shared at once (up to 24).
- Until you open it, the shared file waits on the phone only: it is removed as soon as Spending takes it, after 15 minutes if it is never taken, and when you sign out. If you were signed out, sign in and it is still there.
- Right after installing, the first share can arrive before PointWise is ready; Spending then says so: share it again.

**iPhone:** web apps cannot receive shared files on iPhone (Apple does not support it). Use **choose files** in **Import all your statements** instead; it opens the Files app.

## Without a connection

PointWise needs your server for almost everything, but one thing works without a connection (in a shop with no signal, or when Tailscale is off): **Which card to use**.

- Each time you open the **Dashboard**, PointWise keeps a small card guide on the phone: for each spending category, the best card, whose card it is, its last digits, and its value per dollar.
- Without a connection, opening any PointWise page shows that guide (with the time it was saved) and a **Try again** button.
- Nothing else is kept on the phone: no transactions, balances, statements, offers or sign-in details, and no page is shown from a stored copy.
- **Signing out deletes the guide** from the phone, and so does reaching the sign-in page for any reason (an expired session, someone else signing in on the same phone).

A household member with their own sign-in has no Dashboard, so their phone keeps no guide; the offline page says so.

## When something goes wrong

| What you see | What to do |
|---|---|
| The address does not open on the phone | Tailscale is not connected on the phone, or the phone is signed in to a different tailnet. Open the Tailscale app and check that the server appears in its list. |
| "HTTPS certificates are off for your tailnet" from the script | Part 1, step 2: turn on MagicDNS and Enable HTTPS in the admin console, then run the script again. |
| "Tailscale is installed but not connected" | Sign in to Tailscale on the server (Linux: `sudo tailscale up`), then run the script again. |
| The script says it could not set up Tailscale's HTTPS | Run the command it printed (with `sudo` on Linux). |
| The browser warns about the certificate | You opened the server's plain IP address or another name. Use the `https://….ts.net` address exactly as printed. |
| No **Install app** / the iPhone icon opens Safari | Make sure you used the `https://….ts.net` address; plain `http://` addresses cannot be installed. On iPhone, use Safari for Add to Home Screen. |
| Push notifications cannot be turned on | iPhone: open PointWise from its Home Screen icon (iOS 16.4 or later). Otherwise the server has no push keys: run `bash deploy/deploy.sh` once, which creates them. |
| PointWise is not in the Share menu (Android) | Install it first (Part 2, step 2), and share a PDF or CSV file: other kinds of files are not offered to it. |
| The offline page says no card guide is saved | Open the Dashboard once while online. Signing out removes the guide, so after signing in again open the Dashboard once more. |
| Others on your Wi-Fi can no longer open the old `http://` address | Expected: with Tailscale access PointWise is only reachable through Tailscale. Give them Tailscale too, or go back with `bash deploy/tailscale.sh --off`. |

## Privacy

- Traffic between the phone and the server is end-to-end encrypted by Tailscale (WireGuard). Tailscale's servers help devices find each other but do not see your PointWise data.
- Nothing is opened to the internet: no router ports, no public address.
- The phone keeps what any signed-in browser keeps. Sign out in PointWise to end the session on that phone; remove the phone from your tailnet (admin console, **Machines**) if it is lost.
