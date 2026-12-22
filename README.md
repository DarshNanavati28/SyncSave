# SyncSave

SyncSave turns your Linux laptop into a private file library for one paired Android phone. The laptop runs a small Python service. Both devices use the same installable web app. The app, fonts, QR generator and archive tools run locally.

## First connection

1. Install Python 3.9 or newer on Linux. Use a current Chromium browser on both devices. Install Tailscale on Linux and Android, sign in to the same private network, and connect both devices. [Get Tailscale](https://tailscale.com/download)
2. Extract the SyncSave ZIP on your laptop. Open a terminal in the extracted **SyncSave** folder and run the launcher.

   ```sh
   sh start-linux.sh
   ```

3. Complete the Tailscale HTTPS or Serve setup prompt if one appears. The launcher opens your laptop dashboard and prints its private local sign-in link. Keep that link on the laptop. Leave the launcher running while using the library. The launcher reserves private HTTPS port 9443 for SyncSave. [Tailscale Serve setup](https://tailscale.com/docs/features/tailscale-serve)
4. Choose **Pair a phone** on the laptop. Scan the QR with the phone camera, or open the displayed HTTPS address on the phone and enter the eight-digit code. An invitation lasts five minutes and accepts one successful pairing.
5. In Android Chrome, open the browser menu and choose **Install app** or **Add to Home screen**. You can install the laptop dashboard from Chromium’s install menu as well. Use the same browser profile for future sessions.

Run the launcher again after restarting the laptop. It signs the desktop back in and remembers the paired phone. To try the dashboard on the laptop before connecting Tailscale, run `python3 syncsave.py`. Stop it with Ctrl+C before starting the connected launcher.

## Send, back up and restore

- **Send files** on either device saves the selection to the laptop. Open **Library** on the receiving device, select the transfer, and tap a filename to download it. The laptop can send files while the phone is asleep. They appear when the phone reconnects.
- **Back up a folder** takes a dated snapshot of its files and subfolders. It keeps earlier versions. Completed snapshots appear in the library together. If a transfer breaks, select the folder again. Identical file contents share storage on the laptop. Empty directories are omitted.
- **Watch a folder**, where supported by the browser, remembers selected folders and checks names, sizes and modification times once a minute while SyncSave is visible and connected. Reopen the folder dialog to resume a permission or stop a watch. On browsers offering only the standard picker, select the folder for each backup.
- **WhatsApp backup** accepts shared media folders, exported chats and other files Android exposes through its picker. A common shared-media location is `Android/media/com.whatsapp/WhatsApp/Media`. You can also export a chat in WhatsApp, save it to a shared folder and select its files. These are file restores. WhatsApp manages its private message database and in-app chat-history recovery. [Android shared-storage access](https://developer.android.com/training/data-storage/shared/documents-files)
- **Restore** by opening any collection on the phone or laptop. Tap a file to download it, choose **Restore into a folder** where supported, or download the ZIP and extract it using your file manager. Folder restore creates a new subfolder in the destination you choose.
- **Connection status** on the phone reports whether its authenticated laptop service is reachable. On the desktop, **Phone connected** means the phone recently contacted the service. The library stays available on the phone while the laptop is awake and running SyncSave, even when its dashboard is closed.

## Home Wi-Fi and internet access

Use the same paired address on home Wi-Fi and mobile data. Tailscale negotiates a direct encrypted path when the network permits it, including over the LAN. It can relay encrypted traffic when a direct path is unavailable. Tailscale handles network coordination. Your laptop stores the library. You can check the actual path with `tailscale status` during a transfer. [Tailscale connection types](https://tailscale.com/docs/reference/connection-types)

The backend listens on laptop loopback port 8765. Tailscale Serve on the laptop terminates the phone’s HTTPS session and forwards it to that backend. Use private Serve with SyncSave. If another private service already uses HTTPS port 9443, free that port first. To turn off SyncSave’s private address after stopping the launcher, run `tailscale serve --bg --https=9443 off`. [Serve command reference](https://tailscale.com/docs/reference/tailscale-cli/serve)

## When the laptop is offline

Open SyncSave once on each paired device while connected so the app and package key are available offline.

1. In **Drive fallback**, choose files or a folder. Each package supports up to 96 MiB and 1,024 files. SyncSave archives the selection, then encrypts the entire archive, including filenames, with the browser’s AES-256-GCM implementation and a random nonce.
2. Choose **Share to Drive** on a device with file sharing support and select your Google Drive. Alternatively save the `.ssp` package and upload it yourself. Google Drive receives the ciphertext. Its size and upload time remain visible.
3. On the receiving device, download the package or select it through a system picker that exposes Drive. In **Drive fallback**, choose **Open encrypted package**, then save and extract the unlocked ZIP. The extracted ZIP contains readable files.

Drive is a user-operated fallback. SyncSave has no Google account credentials or automatic Drive polling. Packages can also travel by USB. Pairing a replacement phone revokes the previous phone’s library session and changes the key for new packages. The laptop retains older keys for restoring older packages. Previously authorized devices can still read packages created with keys they already have.

## Where your data lives

The Linux library defaults to `~/.local/share/syncsave`. The catalog contains the file index, paired-device credential hashes and package keys. The `objects` folder holds file contents. Use `python3 syncsave.py --connect --data /your/private/folder` to use a different location.

Transfer encryption ends on your devices. Laptop files are readable by your operating-system account. Use an encrypted Linux volume if you also want disk encryption. Preserve the whole data directory, including the catalog, when moving the library or backing up package keys. Stop SyncSave first. The phone keeps its package key in its browser profile. Clearing site data requires pairing again.

## If the phone cannot connect

Check that the launcher is still running, the laptop is awake, and both devices are connected to the same Tailscale network. Open the full HTTPS address from the laptop’s pairing dialog. The laptop’s 127.0.0.1 address is for the laptop itself. If the code expired, generate another invitation. If the launcher reports a Tailscale permission error, follow the CLI’s operator setup instructions and rerun the launcher under your normal Linux account.

## Build verification

The included source runs directly with Python’s standard library. Browser tests in separate profiles exercised pairing, sending in both directions, folder backup, individual and ZIP restore, offline package creation and decryption. Restored test file contents matched the originals. Testing used desktop Chromium with a phone-sized viewport. Physical Android picker behavior, Google Drive sharing and a live Linux-to-Android Tailscale connection still need verification on your devices.

The app bundles qrcode-generator 1.4.4 (MIT) and zip.js 2.8.23 (BSD-3-Clause). Their notices are in `web/vendor`.
