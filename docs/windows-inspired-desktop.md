# Windows 11-inspired Linux desktop

The cloud desktop is Debian with IceWM; it starts with the dark IceWM theme, wallpaper and centered tint2 panel. The Start button opens an on-demand GTK launcher with a search field, real installed applications and available shortcuts. The menu is deliberately labeled Linux and does not impersonate Windows. It is not Windows. The Start layout uses six columns, shows only available apps, searches installed desktop entries, and lists actual recent files from Documents and Workspace. A taskbar search icon opens the same menu with the search field focused. The Browser WASM option is a separate antiX 26.1 Full live guest: its ISO is not modified by the cloud theme.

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

The menu runs only when requested. Search and All apps use the desktop's installed application entries, and Esc or a click outside closes the menu. The Start button toggles it. Applications launch with their normal desktop entries; the menu does not request privileges. Firefox remains installed but is not added as a button. If a previously saved cloud home restores old theme files, apply the updated script again and save manually if desired.

## Render: appearance tools without sudo

Render runs the desktop in a restricted Debian container. Its `no_new_privs` security flag prevents `sudo` from elevating, so `sudo apt update` and `sudo apt install` cannot work in a running Render session. This is a platform restriction, not an incorrect password. The screenshot's commands need not be rerun: the Render image includes Git, `lxappearance`, `obconf`, the GTK 2 Murrine and pixbuf engines, and Inter. The container image also includes **Fluent-Dark**, built from the open-source [Fluent GTK theme on GitHub](https://github.com/vinceliuice/Fluent-gtk-theme) at pinned commit `7a49a464b0188c340101c52965c18190b1c694cf`; the theme's GPL license accompanies it in the image. You may clone other repositories and install to your home directory without sudo when they support it, but do not run unknown scripts without reviewing them.

After the new Render image is deployed, open **Start → Settings → Appearance (GTK)**, or run `lxappearance` in the terminal. Choose **Fluent-Dark** under Widget and, optionally, Inter under Font, then Apply. Applications may need restarting. The theme changes GTK applications, not IceWM window borders; `obconf` configures Openbox and has no effect on the current IceWM session. It does not turn the desktop into Windows or install LXDE. To keep your chosen settings, use **Save VM** manually. Installing new system packages requires a Dockerfile change and rebuild, not `sudo` inside the running Render desktop. The Browser WASM antiX guest is separate and follows its own package permissions.


## Taskbar, shortcuts, and saved homes

Click the taskbar **Quick settings** icon for real installed app shortcuts and session status, or click the clock for a local calendar. These panels run only when opened and close on Escape or loss of focus. Render is a container: its Quick settings intentionally does not pretend to change Wi-Fi, sound, brightness, or battery state. The network indicator checks for a default route, not internet connectivity. The clock and calendar use the server's local time.

IceWM's native window tiling is bound to **Super/Windows + Left or Right** for half-screen tiling and **Super + Up or Down** for maximize/restore when those settings are not already customized. The browser or operating system may intercept those combinations, and IceWM's native behavior differs from Windows 11 Snap Layouts. Existing IceWM key preferences are left intact. The theme's generated icons are original rather than Windows assets; the flat IceWM frames and lack of Mica blur are deliberate limits.

If a previously saved cloud home restores an older panel or launcher after deployment, boot the desktop and choose **Tools → Apply desktop style** on the website. Confirming applies the shipped theme and restarts the IceWM window manager; save any open work first and then use **Save VM** if you want to keep the refreshed appearance. This action is only enabled for a connected cloud desktop; it doesn't run in a Browser WASM guest. For antiX, share the updated assets and run the 9P command above. Existing GTK settings are preserved; if none exist and the bundled Fluent-Dark theme is installed, it is selected as a fresh-profile default. Existing `lxappearance` choices are not overwritten.
