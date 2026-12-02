# Windows 11-inspired Linux desktop

The cloud desktop is Debian with IceWM; it starts with the new dark IceWM theme, wallpaper and centered tint2 panel. It is not Windows. The Browser WASM option is a separate antiX 26.1 Full live guest: its ISO is not modified by the cloud theme.

## Apply to antiX

1. Boot antiX in Browser WASM with **VirtIO-9P Shared Host Folder** enabled before boot. Wait until the IceWM desktop is ready.
2. Open **Storage** in the website and select **Share theme with antiX**.
3. In an antiX terminal, as the normal desktop user, run:

   ```sh
   sudo mkdir -p /mnt/host && sudo mount -t 9p -o trans=virtio host9p /mnt/host && sh /mnt/host/apply-theme.sh
   ```

   If the share is already mounted, run only `sh /mnt/host/apply-theme.sh`.
4. The theme works without network access. To get the centered panel and Start button, `tint2` and `xdotool` must be installed in antiX. If absent, the script keeps the normal IceWM panel instead; install the packages using antiX's package manager, then run the script again. `xwallpaper` or `feh` is needed for the background; desktop managers that cover the X root may require choosing `~/.local/share/win11-inspired/wallpaper.jpg` in their wallpaper settings.
5. Use **Save VM** manually if you want to resume this live session with the theme. An unsaved live boot is temporary. No automatic saves are added.

The installer keeps unrelated IceWM settings and saves the original `preferences`, `theme`, and `startup` files (when they existed) in `~/.local/share/win11-inspired/backup`. It installs files only under the guest user's home directory. To undo, restore those originals, remove the `# win11-inspired startup` line and following `start-panel` line if the original startup was absent, stop the themed tint2 panels, and restart IceWM. IceWM's normal panel is the fallback if tint2 or xdotool is missing.

A cloud save made with an older desktop configuration can restore that older configuration on boot. The service honors saved files instead of silently rewriting a saved desktop; reapply `sh "$VM_WEB_ROOT/assets/desktop/apply-theme.sh"` in the cloud session to refresh it, then save manually if desired.
