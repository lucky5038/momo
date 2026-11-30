# Git 工作流（N-B助手）

## 分支
| 分支 | 用途 | 规则 |
|---|---|---|
| `main` | 可发版基线 | 只接受已自测的提交；每个版本一个 commit + tag |
| `feat/<主题>` | 在研功能 | 允许未完成；验证通过后合并回 main |
| `fix/<主题>` | 修 bug | 小而快，随时合并 |

当前在研：`feat/l3-act`（桌面自动化：按单号载入 / 点按钮执行）

## 提交
- 一次 commit 只做一件事
- 标题格式：`feat: / fix: / chore: 中文说明`
- 正文写清「改了什么、为什么、怎么验」
- 不提交：`node_modules`、`dist`、`__pycache__`、`*.log`、`shots/`

## 版本
- 版本号同时改 `source/renderer/src/config/app.ts`（APP_VERSION）与 `source/package.json`
- `CHANGELOG.md` 写用户能看懂的条目
- 打包产物归档到 `releases/<版本号>/`
- 每版必打 tag：`git tag -a vX.Y.Z -m "..."`

## 运行时脚本
`source/src/ps/*.ps1` **必须 UTF-8 with BOM**，否则 PowerShell 5.1 按 ANSI 读，中文全乱码。

## 推送（重要）
本机 DNS 把 github.com 解析到不可用 IP，导致 `git push` 报
`Failed to connect to github.com:443`。仓库已本地固定 IP：

```bash
git config --local http.curloptResolve "github.com:443:140.82.113.4"
git -c http.version=HTTP/1.1 push origin <branch>
```

备用可用 IP：140.82.114.4 / 20.27.177.113 / 20.205.243.166。
若报 `Recv failure: Connection was reset`，换一个 IP 重试。