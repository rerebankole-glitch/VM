# Windows 11-inspired Linux desktop

The cloud desktop is Debian with IceWM; it starts with the dark IceWM theme, wallpaper and centered tint2 panel. The Start button opens an on-demand GTK launcher with a search field, real installed applications and available shortcuts. The menu is deliberately labeled Linux and does not impersonate Windows. It is not Windows. The Start layout uses six columns, shows only available apps, searches installed desktop entries plus top-level files in Documents and Workspace, and lists actual recent files from those folders. A taskbar search icon opens the same menu with the search field focused. The Browser WASM option is a separate antiX 26.1 Full live guest: its ISO is not modified by the cloud theme.

## Apply to antiX

1. Boot antiX in Browser WASM with **VirtIO-9P Shared Host Folder** enabled before boot. Wait until the IceWM desktop is ready.
2. Open **Storage** in the website and select **Share theme with antiX**.
3. In an antiX terminal, as the normal desktop user, run:

   ```sh
   sudo mkdir -p /mnt/host && sudo mount -t 9p -o trans=virtio host9p /mnt/host && sh /mnt/host/apply-theme.sh
   ```

   If the share is already mounted, run only `sh /mnt/host/apply-theme.sh`.
4. The theme works without network access. To get the centered panel and Start button, `tint2` and `xdotool` must be installed in antiX. If absent, the script keeps the normal IceWM panel instead; install the packages using antiX's package manager, then run the script again. The richer Start menu and flyouts also need `python3`, `python3-gi`, `gir1.2-gtk-3.0`, and `librsvg2-common` for SVG icons; without them the Start button opens the IceWM menu. `xwallpaper` or `feh` is needed for the background; desktop managers that cover the X root may require choosing `~/.local/share/win11-inspired/wallpaper.jpg` in their wallpaper settings.
5. Use **Save VM** manually if you want to resume this live session with the theme. An unsaved live boot is temporary. No automatic saves are added.

The installer keeps unrelated IceWM settings and saves the original `preferences`, `theme`, and `startup` files (when they existed) in `~/.local/share/win11-inspired/backup`. It installs files only under the guest user's home directory. To undo, restore those originals, remove the `# win11-inspired startup` line and following `start-panel` line if the original startup was absent, stop the themed tint2 panels, and restart IceWM. IceWM's normal panel is the fallback if tint2 or xdotool is missing.

A cloud save made with an older desktop configuration can restore that older configuration on boot. The service honors saved files instead of silently rewriting a saved desktop; reapply `sh "$VM_WEB_ROOT/assets/desktop/apply-theme.sh"` in the cloud session to refresh it, then save manually if desired.

## Design references and limits

The visual direction was informed by [Windows Central's Windows 11 Start screenshot](https://www.windowscentral.com/windows-11-new-start-and-taskbar), [Windows 11 Quick Settings examples](https://www.howtogeek.com/738489/how-windows-11s-new-quick-settings-menu-works/), [Microsoft's taskbar guide](https://support.microsoft.com/en-us/windows/experience/personalization/customize-the-taskbar-in-windows), and [Microsoft Design's Start menu discussion](https://microsoft.design/articles/start-fresh-redesigning-windows-start-menu/) and screenshots of the centered taskbar, app grid and recommended areas in [Windows Central](https://windowscentral.com/windows-11-new-start-and-taskbar) and [XDA](https://www.xda-developers.com/make-the-windows-11-start-menu-completely-black/). Screenshot images are references only; none are bundled. The built-in wallpaper is original generated imagery. Unlike Windows, this Linux menu shows real existing folders instead of fabricated recent files, does not include Windows apps or power controls, and uses opaque styling to keep Render's workload low. IceWM's own window borders and applications are not a pixel-perfect Windows replica.

The menu runs only when requested. Search and All apps use the desktop's installed application entries, and Esc or a click outside closes the menu. The Start button toggles it. Applications launch with their normal desktop entries; the menu does not request privileges. The centered taskbar and Start menu include an installed browser when one is found; on Render this is Firefox ESR, opened with its existing profile and preferences. If a previously saved cloud home restores old theme files, apply the updated script again and save manually if desired.

## Render: appearance tools without sudo

Render runs the desktop in a restricted Debian container. Its `no_new_privs` security flag prevents `sudo` from elevating, so `sudo apt update` and `sudo apt install` cannot work in a running Render session. This is a platform restriction, not an incorrect password. The screenshot's commands need not be rerun: the Render image includes Git, `lxappearance`, `obconf`, the GTK 2 Murrine and pixbuf engines, and Inter. The container image also includes **Fluent-Dark**, built from the open-source [Fluent GTK theme on GitHub](https://github.com/vinceliuice/Fluent-gtk-theme) at pinned commit `7a49a464b0188c340101c52965c18190b1c694cf`; the theme's GPL license accompanies it in the image. You may clone other repositories and install to your home directory without sudo when they support it, but do not run unknown scripts without reviewing them.

After the new Render image is deployed, open **Start → Settings → Appearance (GTK)**, or run `lxappearance` in the terminal. Choose **Fluent-Dark** under Widget and, optionally, Inter under Font, then Apply. Applications may need restarting. The theme changes GTK applications, not IceWM window borders; `obconf` configures Openbox and has no effect on the current IceWM session. It does not turn the desktop into Windows or install LXDE. To keep your chosen settings, use **Save VM** manually. Installing new system packages requires a Dockerfile change and rebuild, not `sudo` inside the running Render desktop. The Browser WASM antiX guest is separate and follows its own package permissions.


## Taskbar, shortcuts, and saved homes

The centered taskbar gives open windows more room and distinguishes active, minimized, and attention-requesting windows. Hover for a window title; click to focus or minimize, or scroll over a task to cycle windows. Middle-click no longer closes an application. The slim button at the far right toggles IceWM's actual show-desktop state when `icesh` is installed. It is omitted when that tool is unavailable. The panel is bounded, although a very large number of tray icons or open windows can still crowd a small display; this is not Windows task grouping or overflow.

Click the taskbar **Quick settings** icon for real installed app shortcuts and session status, or click the clock for a local calendar. These panels run only when opened and close on Escape or loss of focus. Render is a container: its Quick settings intentionally does not pretend to change Wi-Fi, sound, brightness, or battery state. The network indicator checks for a default route, not internet connectivity. The clock and calendar use the server's local time.

IceWM's native window tiling is bound to **Super/Windows + Left or Right** for half-screen tiling and **Super + Up or Down** for maximize/restore when those settings are not already customized. The browser or operating system may intercept those combinations, and IceWM's native behavior differs from Windows 11 Snap Layouts. Existing IceWM key preferences are left intact. The theme's generated icons are original rather than Windows assets; the flat IceWM frames and lack of Mica blur are deliberate limits.

If a previously saved cloud home restores an older panel or launcher after deployment, boot the desktop and choose **Tools → Apply desktop style** on the website. Confirming applies the shipped theme and restarts the IceWM window manager; save any open work first and then use **Save VM** if you want to keep the refreshed appearance. This action is only enabled for a connected cloud desktop; it doesn't run in a Browser WASM guest. For antiX, share the updated assets and run the 9P command above. Existing GTK settings are preserved; if none exist and the bundled Fluent-Dark theme is installed, it is selected as a fresh-profile default. Existing `lxappearance` choices are not overwritten.


## Browser, files and keyboard shortcuts

The taskbar browser launcher uses an installed browser (Firefox ESR first on Render, then Firefox, Chromium or Chrome) and does not install one, change the browser profile, or fabricate a browser icon if no supported executable is found. The file manager is PCManFM: it already supports tabs. A user-space **Open in Terminal** custom action is provided for selected directories; if the distribution's PCManFM/libfm does not enable custom actions, its **Tools → Open Current Folder in Terminal** or F4 may be available instead. Search scans at most 250 top-level entries each in Documents and Workspace, without following symlinks; it is not a full-disk index.

Where not already customized, **Super+E** opens Files, **Super+I** opens GTK appearance, while IceWM’s own desktop and workspace shortcuts remain available. Keybindings are written in `~/.icewm/keys`, preserving existing bindings and the system defaults; IceWM may prioritize an existing `~/.config/icewm/keys` instead, and the browser/host OS may intercept Super combinations. The initial user keys file is backed up in `~/.local/share/win11-inspired/backup/keys` when it exists.

This is a lightweight Linux approximation, not a complete Windows shell. There is no guarantee of Mica/Acrylic blur, rounded window-manager frame corners, Snap Assist groups, live task thumbnails, Windows lock screen, system-wide GTK/Qt/Chromium theme consistency, hardware volume/brightness control, or the other Windows-only functions listed in the request. Render's restricted container cannot change host hardware or install OS packages at runtime. System and browser changes are only applied where the necessary tools and permissions actually exist; no fake toggles are installed.

## Protecting a saved cloud workspace

Boot attempts to restore the saved cloud home. If the vault or restore fails, the desktop can still connect, but it may show a fresh or partially restored home. The website displays a warning and asks before an explicit **Save VM** can replace the saved copy. The server also blocks an ordinary save after a known restore failure, including from another tab connected to the same server; confirming the overwrite bypasses that block. No automatic save was added.

To retry, disconnect and Boot again. Retrying a restore may replace files in the current session, so preserve new work separately first. The guard is a safety net, not a backup or a guarantee: failure state is held in server memory and is not shared across different servers or retained after a restart. It protects only failures the service detects, not changes or files it cannot save.

## Cloud backup and VM responsiveness

**Snapshots → Download saved workspace** downloads the most recent manually saved cloud home as a `.tar.gz` archive. It includes only what the cloud save contains; it is not a full machine image and does not include unsaved work, running applications or the exclusions listed in the server save script. Keep the download private: it may contain personal files and browser data. Browser WASM snapshots are separate and continue to use Export `.bin`. There is no one-click cloud archive import yet.

The taskbar's **All open windows** button opens IceWM's real window list, including windows that may be hard to reach when the taskbar is crowded. It is a navigation fallback, not Windows-style task grouping or automatic tray overflow.

The cloud startup path avoids repeatedly launching Python while waiting for VNC, avoids an extra wallpaper repaint and leaves the optional OpenGL diagnostic probe off by default so it does not compete with the desktop during startup. The software graphics stack remains available to applications; run `glxinfo -B` when you need GPU details. Operators can opt in to probing with `GPU_PROBE_ON_START=1`. These changes reduce unnecessary startup work but do not change Render's CPU/RAM quota, and they have not been benchmarked against the live VM.

Authentication now fails closed if owner verification is unavailable. Previously verified tokens may be cached for up to 60 seconds on the VM server; after that, an authentication-service outage blocks new requests rather than accepting unverified tokens. Protect the save key and password; the cloud vault function must also be updated for owner authentication on its archive endpoints to take effect.
