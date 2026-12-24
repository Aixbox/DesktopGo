export const backupMessages = {
  '保存位置：{path}': 'Saved to: {path}',
  '导入项目本身是备份文件，无法重复打包。请先将它移出导入项目。':
    'An imported item is itself a backup and cannot be included. Move it out of the imported items first.',
  备份与恢复: 'Backup and restore',
  创建完整备份: 'Create full backup',
  从备份恢复: 'Restore from backup',
  '升级前保存当前档案的设置、两种网格布局和历史、图标库、壁纸、搜索记录、AI 密钥与对话、知识库及托管文件。':
    'Before updating, save settings, both grid layouts and history, icons, wallpaper, search history, AI keys, conversations, knowledge and managed files for this profile.',
  '保存为加密的 .dgobak 文件。默认导入目录包含子文件夹；自定义目录只收录可识别的托管项目。外部文件仅保存引用。':
    'Save one encrypted .dgobak file. Includes subfolders of the default import folder and identifiable managed items in custom folders. External files are referenced only.',
  '可先查看摘要再决定是否恢复。支持当前发行渠道的 .dgobak 和正式版 1.0.9 手工 ZIP。':
    'Review the contents before restoring. Use a .dgobak from this channel or a manual 1.0.9 ZIP in the release edition.',
  '完整备份已保存并通过校验。': 'Backup saved and verified.',
  '数据已恢复。': 'Data restored.',
  '恢复未完成，已保留原数据。': 'Restore failed. Your previous data was preserved.',
  '恢复前的加密安全副本：{path}': 'Encrypted pre-restore backup: {path}',
  '请选择保存位置，正在收集、加密并校验数据…':
    'Choose a destination. Collecting, encrypting and verifying data…',
  '请选择备份，正在检查文件和布局…': 'Choose a backup. Checking files and layouts…',
  '正在为当前数据创建加密安全副本，随后将重启…': 'Backing up your current data before restarting…',
  '正在清理临时文件…': 'Removing temporary files…',
  '恢复已安排，正在重启 DesktopGo…': 'Restore scheduled. Restarting DesktopGo…',
  '{icons} 个图标 · {history} 条布局历史 · {imports} 个导入文件':
    '{icons} icons · {history} layout versions · {imports} imported files',
  '共 {files} 个文件，{size} MB': '{files} files in total, {size} MB',
  '{count} 个图标含外部引用。原文件不在备份中，换机后可能需要重新指定。':
    '{count} icons reference external files. The originals are not included. You may need to relink them on another PC.',
  '此 1.0.9 手工 ZIP 未加密，无法验证来源。仅恢复自己信任的备份。':
    'This manual 1.0.9 ZIP is unencrypted and its origin cannot be verified. Only restore a backup you trust.',
  '确认后将用刚输入的密码为当前数据创建安全副本，然后重启并覆盖本档案的设置、布局、图标库和 AI 等数据。':
    'DesktopGo will back up your current data with the password you entered, restart and replace this profile’s settings, layouts, icons, AI data and other saved data.',
  '导入文件将放入本机 Imported Files 下的新目录，不覆盖已有文件。后续导入使用默认目录。':
    'Imported files will go into a new folder under Imported Files without replacing existing files. Future imports will use the default folder.',
  确认恢复并重启: 'Restore and restart',
  '请妥善保管密码。密码丢失后，无法找回备份中的数据。':
    'Keep this password safe. Without it you cannot recover this backup.',
  '输入备份密码。若选择未加密的 1.0.9 ZIP，请设置新密码保护恢复前的安全副本。':
    'Enter the backup password. For an unencrypted 1.0.9 ZIP, set a new password to protect your pre-restore backup.',
  '备份密码（至少 10 个字符）': 'Backup password (at least 10 characters)',
  再次输入密码: 'Enter the password again',
  选择保存位置: 'Choose destination',
  选择文件并校验: 'Choose file and verify',
  '请使用至少 10 个字符的密码。': 'Use a password with at least 10 characters.',
  '两次输入的密码不一致。': 'The passwords do not match.',
  '请先结束拖动、AI 任务或其他备份操作。':
    'Finish dragging, AI tasks or other backup operations first.',
  '备份格式无效或版本不受支持。': 'Invalid or unsupported backup format.',
  '路径不安全、重复或包含链接。请使用本机普通目录。':
    'A path is unsafe, duplicated or contains a link. Use a regular local folder.',
  '备份与当前发行渠道不匹配。1.0.9 ZIP 仅可在正式版恢复。':
    'This backup is from another channel. Restore 1.0.9 ZIPs only in the release edition.',
  '密码不正确，或加密文件已损坏。': 'Incorrect password or damaged encrypted file.',
  '文件完整性检查失败，请使用其他备份。': 'File verification failed. Try another backup.',
  '数据库或布局检查失败，请检查数据后重试。':
    'Database or layout validation failed. Check the data and try again.',
  '缺少必要的配置、图标或导入文件，请检查原始数据。':
    'Required settings, icons or imported files are missing. Check the original data.',
  '数据已更改，请重新开始。': 'Data changed. Start again.',
  '磁盘空间不足，请释放空间后重试。': 'Not enough disk space. Free space and try again.',
  '读写失败，请检查文件权限、占用情况和磁盘空间。':
    'Could not read or write files. Check permissions, file locks and free space.',
  '备份超出文件数量或大小限制。': 'The backup exceeds the file count or size limit.',
  '请先结束布局编辑和预览，等待保存完成后重试。':
    'Finish editing or previewing layouts and wait for changes to save, then retry.',
  '上次恢复意外中断。': 'The previous restore was interrupted.',
}
