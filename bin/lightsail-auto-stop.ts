#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { LightsailAutoStopStack } from '../lib/lightsail-auto-stop-stack';

const app = new cdk.App();

function getConfig(name: string, contextName: string, defaultValue?: string): string {
  const value = process.env[name] ?? app.node.tryGetContext(contextName) ?? defaultValue;
  if (value === undefined || value === '') {
    throw new Error(`Missing required config: ${name}. Set the environment variable or pass -c ${contextName}=...`);
  }

  return value;
}

function getOptionalConfig(name: string, contextName: string, defaultValue: string): string {
  return process.env[name] ?? app.node.tryGetContext(contextName) ?? defaultValue;
}

function parseBoolean(value: string, name: string): boolean {
  const normalized = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'y'].includes(normalized)) {
    return true;
  }
  if (['false', '0', 'no', 'n'].includes(normalized)) {
    return false;
  }

  throw new Error(`${name} must be true or false, got: ${value}`);
}

function parseNumber(value: string, name: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${name} must be a positive number, got: ${value}`);
  }

  return parsed;
}

new LightsailAutoStopStack(app, 'LightsailAutoStopStack', {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION,
  },

  notificationEmail: getConfig('NOTIFICATION_EMAIL', 'notificationEmail'),
  targetTagKey: getOptionalConfig('TARGET_TAG_KEY', 'targetTagKey', 'AutoStop'),
  targetTagValue: getOptionalConfig('TARGET_TAG_VALUE', 'targetTagValue', 'true'),
  stopThresholdPercent: parseNumber(
    getOptionalConfig('STOP_THRESHOLD_PERCENT', 'stopThresholdPercent', '100'),
    'STOP_THRESHOLD_PERCENT',
  ),
  dryRun: parseBoolean(getOptionalConfig('DRY_RUN', 'dryRun', 'true'), 'DRY_RUN'),
  countBothDirections: parseBoolean(
    getOptionalConfig('COUNT_BOTH_DIRECTIONS', 'countBothDirections', 'true'),
    'COUNT_BOTH_DIRECTIONS',
  ),
  sendDryRunAlerts: parseBoolean(
    getOptionalConfig('SEND_DRY_RUN_ALERTS', 'sendDryRunAlerts', 'false'),
    'SEND_DRY_RUN_ALERTS',
  ),
  reportTimezone: getOptionalConfig('REPORT_TIMEZONE', 'reportTimezone', 'Asia/Shanghai'),
});
