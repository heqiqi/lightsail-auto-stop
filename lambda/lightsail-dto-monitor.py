import json
import os
from datetime import datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import boto3


GB = 1000 * 1000 * 1000
DAY_SECONDS = 24 * 60 * 60

SNS_TOPIC_ARN = os.environ["SNS_TOPIC_ARN"]
TARGET_TAG_KEY = os.getenv("TARGET_TAG_KEY", "AutoStop")
TARGET_TAG_VALUE = os.getenv("TARGET_TAG_VALUE", "true")
STOP_THRESHOLD_PERCENT = float(os.getenv("STOP_THRESHOLD_PERCENT", "100"))
DRY_RUN = os.getenv("DRY_RUN", "true").lower() in ("true", "1", "yes", "y")
COUNT_BOTH_DIRECTIONS = os.getenv("COUNT_BOTH_DIRECTIONS", "true").lower() in ("true", "1", "yes", "y")
SEND_DRY_RUN_ALERTS = os.getenv("SEND_DRY_RUN_ALERTS", "false").lower() in ("true", "1", "yes", "y")
REPORT_TIMEZONE = os.getenv("REPORT_TIMEZONE", "Asia/Shanghai")

lightsail = boto3.client("lightsail")
sns = boto3.client("sns")


def log_event(level, message, **kwargs):
    payload = {"level": level, "message": message, **kwargs}
    print(json.dumps(payload, ensure_ascii=False, default=str))


def utc_now():
    return datetime.now(timezone.utc)


def as_utc(value):
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def local_datetime(value):
    try:
        return value.astimezone(ZoneInfo(REPORT_TIMEZONE))
    except Exception:
        return value


def month_start(value):
    return value.replace(day=1, hour=0, minute=0, second=0, microsecond=0)


def next_month_start(value):
    if value.month == 12:
        return value.replace(year=value.year + 1, month=1, day=1, hour=0, minute=0, second=0, microsecond=0)

    return value.replace(month=value.month + 1, day=1, hour=0, minute=0, second=0, microsecond=0)


def format_datetime(value):
    return local_datetime(value).strftime("%Y-%m-%d %H:%M:%S %Z")


def format_gb(value):
    return f"{value / GB:.2f} GB"


def format_percent(value):
    return f"{value:.2f}%"


def list_instances():
    instances = []
    paginator = lightsail.get_paginator("get_instances")
    for page in paginator.paginate():
        instances.extend(page.get("instances", []))
    return instances


def get_instance_details(instance_name):
    return lightsail.get_instance(instanceName=instance_name)["instance"]


def state_name(instance):
    state = instance.get("state", {})
    if isinstance(state, dict):
        return state.get("name", "unknown")
    return str(state)


def has_target_tag(instance):
    for tag in instance.get("tags", []):
        if tag.get("key") == TARGET_TAG_KEY and str(tag.get("value", "")) == TARGET_TAG_VALUE:
            return True
    return False


def list_target_instances():
    target_instances = []

    for instance in list_instances():
        candidate = instance
        if "tags" not in candidate:
            candidate = get_instance_details(instance["name"])

        if has_target_tag(candidate):
            target_instances.append(candidate)

    return target_instances


def metric_names():
    if COUNT_BOTH_DIRECTIONS:
        return ["NetworkOut", "NetworkIn"]
    return ["NetworkOut"]


def get_metric_usage(instance_name, metric_name, start_time, end_time):
    if start_time >= end_time:
        return 0

    response = lightsail.get_instance_metric_data(
        instanceName=instance_name,
        metricName=metric_name,
        period=DAY_SECONDS,
        unit="Bytes",
        statistics=["Sum"],
        startTime=start_time,
        endTime=end_time,
    )

    return sum(float(data_point.get("sum", 0)) for data_point in response.get("metricData", []))


def get_total_usage(instance_name, start_time, end_time):
    return sum(get_metric_usage(instance_name, metric_name, start_time, end_time) for metric_name in metric_names())


def get_month_quota_bytes(instance, now):
    allocated_gb = float(instance["networking"]["monthlyTransfer"]["gbPerMonthAllocated"])
    created_at = as_utc(instance["createdAt"])
    current_month_start = month_start(now)
    current_next_month_start = next_month_start(now)

    if current_month_start <= created_at < current_next_month_start:
        month_seconds = (current_next_month_start - current_month_start).total_seconds()
        active_seconds = (current_next_month_start - created_at).total_seconds()
        allocated_gb = allocated_gb * max(active_seconds, 0) / month_seconds

    return allocated_gb * GB


def collect_instance_summary(instance, now, include_weekly_usage):
    instance_name = instance["name"]
    details = get_instance_details(instance_name)
    quota_bytes = get_month_quota_bytes(details, now)
    month_usage_bytes = get_total_usage(instance_name, month_start(now), now)
    weekly_usage_bytes = get_total_usage(instance_name, now - timedelta(days=7), now) if include_weekly_usage else None
    usage_percent = (month_usage_bytes / quota_bytes) * 100 if quota_bytes > 0 else 0

    return {
        "name": instance_name,
        "state": state_name(details),
        "quota_bytes": quota_bytes,
        "month_usage_bytes": month_usage_bytes,
        "weekly_usage_bytes": weekly_usage_bytes,
        "usage_percent": usage_percent,
    }


def publish_notification(subject, message):
    sns.publish(
        TopicArn=SNS_TOPIC_ARN,
        Subject=subject,
        Message=message,
    )


def build_alert_message(summary, action):
    lines = [
        "Lightsail 流量超限告警",
        "",
        f"实例名称: {summary['name']}",
        f"当前状态: {summary['state']}",
        f"本月累计流量: {format_gb(summary['month_usage_bytes'])}",
        f"月流量配额: {format_gb(summary['quota_bytes'])}",
        f"本月已使用比例: {format_percent(summary['usage_percent'])}",
        f"停机阈值: {format_percent(STOP_THRESHOLD_PERCENT)}",
        f"统计方向: {'NetworkIn + NetworkOut' if COUNT_BOTH_DIRECTIONS else 'NetworkOut'}",
        f"执行动作: {action}",
    ]

    if DRY_RUN:
        lines.append("")
        lines.append("当前 DRY_RUN=true，本次不会真正停机。")

    return "\n".join(lines)


def build_weekly_report(success_summaries, failed_summaries, now):
    lines = [
        "Lightsail 每周流量报告",
        "",
        f"生成时间: {format_datetime(now)}",
        f"目标标签: {TARGET_TAG_KEY}={TARGET_TAG_VALUE}",
        f"统计方向: {'NetworkIn + NetworkOut' if COUNT_BOTH_DIRECTIONS else 'NetworkOut'}",
        "说明: 停机判断使用“本月累计 / 月流量配额”，最近 7 天流量只用于趋势参考。",
        "",
    ]

    if not success_summaries and not failed_summaries:
        lines.append("没有找到匹配目标标签的 Lightsail 实例。")
        return "\n".join(lines)

    for summary in success_summaries:
        lines.extend(
            [
                f"实例: {summary['name']}",
                f"状态: {summary['state']}",
                f"最近 7 天流量: {format_gb(summary['weekly_usage_bytes'])}",
                f"本月累计流量: {format_gb(summary['month_usage_bytes'])}",
                f"月流量配额: {format_gb(summary['quota_bytes'])}",
                f"本月已使用比例: {format_percent(summary['usage_percent'])}",
                "",
            ]
        )

    for failed_summary in failed_summaries:
        lines.extend(
            [
                f"实例: {failed_summary['name']}",
                f"状态: 统计失败",
                f"错误: {failed_summary['error']}",
                "",
            ]
        )

    return "\n".join(lines).strip()


def build_enforce_failure_message(failed_instances, processed, now):
    lines = [
        "Lightsail 流量巡检失败告警",
        "",
        f"生成时间: {format_datetime(now)}",
        f"目标标签: {TARGET_TAG_KEY}={TARGET_TAG_VALUE}",
        f"本次检查实例数: {processed}",
        f"处理失败实例数: {len(failed_instances)}",
        "",
        "以下实例在本次巡检中处理失败，可能未能按预期停机，请及时排查，避免产生超额费用：",
        "",
    ]

    for failed in failed_instances:
        lines.extend(
            [
                f"实例: {failed['name']}",
                f"错误: {failed['error']}",
                "",
            ]
        )

    return "\n".join(lines).strip()


def stop_instance(instance_name):
    lightsail.stop_instance(instanceName=instance_name, force=True)


def enforce_limits():
    now = utc_now()
    processed = 0
    actions = 0
    failed_instances = []

    for instance in list_target_instances():
        processed += 1
        instance_name = instance["name"]

        try:
            summary = collect_instance_summary(instance, now, include_weekly_usage=False)
            if summary["state"] != "running":
                log_event("INFO", "skip non-running instance", instance=instance_name, state=summary["state"])
                continue

            log_event(
                "INFO",
                "instance usage checked",
                instance=instance_name,
                state=summary["state"],
                month_usage_bytes=summary["month_usage_bytes"],
                quota_bytes=summary["quota_bytes"],
                usage_percent=summary["usage_percent"],
            )

            if summary["usage_percent"] < STOP_THRESHOLD_PERCENT:
                continue

            if DRY_RUN:
                actions += 1
                action = "dry-run"
                if SEND_DRY_RUN_ALERTS:
                    publish_notification("Lightsail Traffic Dry Run Alert", build_alert_message(summary, action))
                log_event("WARNING", "traffic exceeds threshold in dry-run mode", instance=instance_name)
                continue

            publish_notification("Lightsail Traffic Alert", build_alert_message(summary, "stop-instance"))
            stop_instance(instance_name)
            actions += 1
            log_event("WARNING", "instance stopped after traffic threshold exceeded", instance=instance_name)
        except Exception as exc:
            failed_instances.append({"name": instance_name, "error": str(exc)})
            log_event("ERROR", "failed to process instance", instance=instance_name, error=str(exc))

    if failed_instances:
        try:
            publish_notification(
                "Lightsail Traffic Enforcement Failure",
                build_enforce_failure_message(failed_instances, processed, now),
            )
        except Exception as exc:
            log_event("ERROR", "failed to publish enforcement failure notification", error=str(exc))

    return {"processed": processed, "actions": actions, "failures": len(failed_instances)}


def send_weekly_report():
    now = utc_now()
    success_summaries = []
    failed_summaries = []

    for instance in list_target_instances():
        instance_name = instance["name"]
        try:
            success_summaries.append(collect_instance_summary(instance, now, include_weekly_usage=True))
        except Exception as exc:
            failed_summaries.append({"name": instance_name, "error": str(exc)})
            log_event("ERROR", "failed to collect weekly report data", instance=instance_name, error=str(exc))

    report = build_weekly_report(success_summaries, failed_summaries, now)
    publish_notification("Lightsail Weekly Traffic Report", report)
    return {"reported": len(success_summaries), "failures": len(failed_summaries)}


def lambda_handler(event, context):
    action = (event or {}).get("action", "enforce")

    if action == "weekly-report":
        result = send_weekly_report()
    elif action == "enforce":
        result = enforce_limits()
    else:
        raise ValueError(f"Unsupported action: {action}")

    return {
        "statusCode": 200,
        "body": json.dumps({"action": action, **result}, ensure_ascii=False),
    }
