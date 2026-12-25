# LIB-01 接入

启动台已有控制器和网格回调继续使用，抽屉从 `useIconStore` 读当前模式。给 `LayoutLibraryDrawer` 传 `onAskLibrary={openAssistant}`；不传则不显示按钮。把启动台命名提示换成 `libraryText('给这份布局起个名字。')`，`layout-library/messages.ts` 导出 `libraryMessages`。`LibraryContext` 只包含 `{source:'library',layoutMode,containerId:'library:<mode>',selectedIds:[versionId],versionRevision}`，不含授权、缩略图和布局。宿主把 ID 和修订绑定到任务基线，范围锁定时只允许选中版本。读上下文不应用版本。

可信宿主按任务加载，不对模型或 CLI 暴露这些端口。只向 DesktopGo CLI 和内置助手开放同一能力目录。

```ts
const state = await loadLibrarySnapshot(context, localIcons, entry?.versionRevision)
// 同一基线返回同一份不可变本地快照；会话、对象、模式、设置或资源变化后返回 null。
const read: SnapshotReader = ctx => isStillCurrent(ctx) ? state : null
const ports = libraryPorts(read) // 自定义 W02 日志时第二参数传同一个 storage
const pipeline = buildLibraryPipeline(read, measure) // W10 临时测量
const plans = createPlanCoordinator({ authority, ...ports }, { pipeline })
const unregister = registerLibraryCapabilities(registry, read, plans)
```

- `context.scope.operations` 和实时授权都需包含本次 `library.*` 具体能力；按可信任务范围核发 `library:paged` 或 `library:scroll`、可见版本 ID、相关图标、文件夹、组件和分组 ID。`layoutTargets` 用于本机枚举，不等于授权；保护对象不能放行。图标传启动台完整目录，不是模型可见的子集。变更后重读，失效时不要原地更新快照。清除任务时 `unregister()`。
- `library.list` 分页，`library.compare` 可选第二版本，`library.preview` 返回适配摘要；其余调用只返回 W02 草稿引用。`library.apply` 用 W03 生成实测预览，由 W02 统一提交和撤销；命名保存、复制、重命名走 `ports.actions`，删除只限自存版本并单独 L4 本人确认。只接受独立布局库方案，不把其他能力的变更交给这些端口。统一宿主按 `capabilityId` 分派 `resolve/apply`，按 `JSON.parse(ref)[0] === 'library'` 路由本模块补偿；`confirm` 的真实核销和跨重启日志由 W02 管理。原生结果不明时人工核对，不重放。
- `libraryCoverage` 记录模型可调用的只读/预览入口，`metadata(id,true)` 对应实际 W02 写入级别。测试 `library.test.js` 使用内存 IPC 和真实 W02/W03，不接触个人数据库。
