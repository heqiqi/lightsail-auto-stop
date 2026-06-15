# Lightsail 自动流量巡检与停机

这个项目会把一套轻量的控制程序部署到 AWS 托管服务中，用来定时检查 Amazon Lightsail 实例流量。当实例本月累计流量超过阈值时，程序会通过邮件通知你，并在正式模式下自动停止实例。

项目当前支持：

- 每分钟检查一次目标 Lightsail 实例
- 只管理带指定 tag 的实例，避免误停其他机器
- 超过阈值后发送 SNS 邮件通知
- `DRY_RUN=true` 时只记录日志，不真正停机
- 每周日北京时间 09:00 发送一次流量周报
- 周报同时展示“最近 7 天流量”和“本月累计流量”

## 架构

部署后会创建这些 AWS 资源：

- EventBridge Rule：每分钟触发一次巡检
- EventBridge Rule：每周日触发一次周报
- Lambda：执行 Lightsail 流量检查、告警、停机和周报逻辑
- SNS Topic：向邮箱发送告警和周报
- CloudWatch Logs：保存 Lambda 运行日志，默认保留 14 天

不需要在每台 Lightsail 实例里安装脚本，也不需要额外购买控制 VPS。

## 如何部署到 AWS Lambda

这个项目的部署方式不是在 AWS Lambda 控制台里手动创建函数、上传 zip，而是通过 **AWS CDK** 自动创建整套资源：

- Lambda 函数
- EventBridge 定时规则
- SNS 邮件通知
- Lambda 运行权限
- CloudWatch Logs

也就是说，执行 `npm run cdk -- deploy` 时，CDK 会把 `lambda/lightsail-dto-monitor.py` 打包并部署成 Lambda，同时把触发器和依赖资源一起建好。

如果你只是想“把代码放进 Lambda”，理论上也可以手工创建这些资源，但这个仓库没有提供单独的控制台部署模板；当前推荐且默认支持的方式就是 **CDK 部署**。

## 前置条件

你需要准备：

- Node.js 20 或更高版本，以及 npm
- AWS CLI 或其他可用的 AWS 凭证配置方式
- 已 bootstrap 过的 CDK 环境
- 一个用于接收通知的邮箱地址

如果当前 AWS 账号和区域还没有 bootstrap，可以先执行：

```bash
npm install
npm run cdk -- bootstrap
```

建议先确认 AWS 凭证和目标区域已经可用，例如：

```bash
aws sts get-caller-identity
aws configure list
```

## 部署清单

下面这份清单按“从 0 到可用”的顺序整理，适合第一次部署时逐项确认。

- [ ] 准备一个能执行部署命令的环境，例如本地电脑、AWS CloudShell、CI 或临时 VPS
- [ ] 确认这台机器已经安装 Node.js 20+、npm 和 AWS CLI
- [ ] 配置好 AWS 凭证，并确认 `AWS_PROFILE` 或默认凭证可用
- [ ] 确认 `AWS_DEFAULT_REGION` 与目标 Lightsail 实例所在区域一致
- [ ] 在目标 AWS 账号/区域中执行过 `cdk bootstrap`
- [ ] 运行 `npm install` 安装项目依赖
- [ ] 给要托管的 Lightsail 实例打上 `AutoStop=true` 标签
- [ ] 准备一个可收信的邮箱，用于接收 SNS 告警和周报
- [ ] 首次部署时使用 `DRY_RUN=true` 执行 `npm run cdk -- deploy`
- [ ] 打开邮箱，确认 AWS SNS 发来的订阅确认邮件
- [ ] 到 AWS 控制台确认 Lambda、EventBridge、SNS 和 CloudWatch Logs 已创建
- [ ] 观察 1 到 2 天，确认日志、告警和周报都符合预期
- [ ] 确认无误后，用 `DRY_RUN=false` 再部署一次，正式启用自动停机

可以直接参考下面这组最短命令：

```bash
export AWS_PROFILE=your-profile
export AWS_DEFAULT_REGION=ap-southeast-1

npm install
npm run cdk -- bootstrap

aws lightsail tag-resource \
  --resource-name your-lightsail-instance-name \
  --tags key=AutoStop,value=true

NOTIFICATION_EMAIL=you@example.com \
DRY_RUN=true \
npm run cdk -- deploy
```

## 给 Lightsail 实例打 tag

默认只监控带有 `AutoStop=true` 的 Lightsail 实例。请先给你要管理的 Lightsail 打上这个 tag。

可以在 AWS 控制台里操作，也可以用 AWS CLI：

```bash
aws lightsail tag-resource \
  --resource-name your-lightsail-instance-name \
  --tags key=AutoStop,value=true
```

如果你想使用别的 tag，可以在部署时配置 `TARGET_TAG_KEY` 和 `TARGET_TAG_VALUE`。

## 部署

下面这组步骤就是完整的 “部署到 AWS Lambda” 流程。

1. 安装依赖

```bash
npm install
```

2. 首次使用当前账号/区域时执行 bootstrap

```bash
npm run cdk -- bootstrap
```

3. 用 dry-run 模式部署到 Lambda

```bash
NOTIFICATION_EMAIL=you@example.com \
DRY_RUN=true \
npm run cdk -- deploy
```

4. 到邮箱里确认 SNS 订阅邮件

如果不点击确认链接，Lambda 触发后的告警和周报都不会发到邮箱。

5. 在 AWS 控制台确认资源是否创建成功

- Lambda: `LightsailAutoStopStack-lightsail-dto-monitor`
- EventBridge Rules: 每分钟巡检 + 每周报告
- SNS Topic: 邮件通知主题
- CloudWatch Logs: `/aws/lambda/LightsailAutoStopStack-lightsail-dto-monitor`

第一次建议使用 `DRY_RUN=true`，先观察 1 到 2 天，确认日志和周报符合预期后再开启真正停机。

```bash
npm install

NOTIFICATION_EMAIL=you@example.com \
DRY_RUN=true \
npm run cdk -- deploy
```

部署完成后，AWS SNS 会给 `NOTIFICATION_EMAIL` 发送一封订阅确认邮件。你需要打开邮件并点击确认链接，否则后续告警和周报不会投递到邮箱。

## 推荐配置

这些参数都可以通过环境变量配置：

| 环境变量 | 默认值 | 说明 |
| --- | --- | --- |
| `NOTIFICATION_EMAIL` | 无，必填 | 接收 SNS 邮件的邮箱 |
| `TARGET_TAG_KEY` | `AutoStop` | 目标实例 tag key |
| `TARGET_TAG_VALUE` | `true` | 目标实例 tag value |
| `STOP_THRESHOLD_PERCENT` | `100` | 本月累计流量达到多少百分比后触发动作 |
| `DRY_RUN` | `true` | `true` 时不真正停机 |
| `COUNT_BOTH_DIRECTIONS` | `true` | `true` 时统计 `NetworkIn + NetworkOut`，否则只统计 `NetworkOut` |
| `SEND_DRY_RUN_ALERTS` | `false` | `DRY_RUN=true` 时是否仍发送超限告警邮件 |
| `REPORT_TIMEZONE` | `Asia/Shanghai` | 周报里显示时间使用的时区 |

也可以用 CDK context 传参，例如：

```bash
npm run cdk -- deploy \
  -c notificationEmail=you@example.com \
  -c dryRun=true
```

## 正式启用停机

确认 dry-run 结果没问题后，再部署一次并关闭 dry-run：

```bash
NOTIFICATION_EMAIL=you@example.com \
DRY_RUN=false \
npm run cdk -- deploy
```

正式模式下，当某台目标 Lightsail 的本月累计流量达到 `STOP_THRESHOLD_PERCENT` 后，Lambda 会先发送告警邮件，然后调用 Lightsail API 停止该实例。

## 手动在 Lambda 控制台部署可以吗

可以，但不推荐，因为你还需要自己额外完成这些配置：

- 创建 Python 3.11 Lambda，并上传 `lambda/lightsail-dto-monitor.py`
- 把 handler 设置为 `lightsail-dto-monitor.lambda_handler`
- 配置环境变量，例如 `SNS_TOPIC_ARN`、`TARGET_TAG_KEY`、`DRY_RUN`
- 给 Lambda 绑定 `lightsail:GetInstances`、`lightsail:GetInstance`、`lightsail:GetInstanceMetricData`、`lightsail:StopInstance` 和 `sns:Publish` 权限
- 手工创建两个 EventBridge 规则来触发 Lambda
- 手工创建 SNS Topic 和邮箱订阅

所以如果你的目标只是把项目跑起来，直接用 CDK 部署会更省事，也更不容易漏权限或漏触发器。

## 周报口径

周报每周日北京时间 09:00 发送，邮件中每台实例会展示：

- 当前状态
- 最近 7 天流量
- 本月累计流量
- 月流量配额
- 本月已使用比例

其中“最近 7 天流量”只用于观察趋势；自动停机判断只看“本月累计流量 / 月流量配额”。这样即使在每月 1 日附近，也不会把上个月的流量错误地算进本月停机判断。

## 本地验证

```bash
npm run build
npm test
```

如果本地还没有安装依赖，请先运行：

```bash
npm install
```

## 常用命令

```bash
npm run build
npm test
npm run cdk -- diff
npm run cdk -- deploy
npm run cdk -- destroy
```

## 注意事项

- EventBridge cron 使用 UTC 时间，本项目的周报规则配置为 UTC 周日 01:00，也就是北京时间周日 09:00。
- 默认 `SEND_DRY_RUN_ALERTS=false`，是为了避免 dry-run 阶段实例超限后每分钟重复发告警邮件。周报邮件仍会正常发送。
- 这个项目只管理当前部署区域内的 Lightsail 实例。如果你的 Lightsail 在多个 AWS 区域，需要分别在对应区域部署。
- Lambda 权限允许读取 Lightsail 实例和流量指标，并在正式模式下停止实例。请务必使用 tag 限定目标实例。
