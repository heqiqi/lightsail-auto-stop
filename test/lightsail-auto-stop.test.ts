import * as cdk from 'aws-cdk-lib';
import { Template } from 'aws-cdk-lib/assertions';
import { LightsailAutoStopStack } from '../lib/lightsail-auto-stop-stack';

describe('LightsailAutoStopStack', () => {
  const app = new cdk.App();
  const stack = new LightsailAutoStopStack(app, 'TestLightsailAutoStopStack', {
    notificationEmail: 'ops@example.com',
    targetTagKey: 'AutoStop',
    targetTagValue: 'true',
    stopThresholdPercent: 100,
    dryRun: true,
    countBothDirections: true,
    reportTimezone: 'Asia/Shanghai',
  });
  const template = Template.fromStack(stack);

  test('creates the monitor Lambda with expected environment', () => {
    template.hasResourceProperties('AWS::Lambda::Function', {
      Runtime: 'python3.11',
      Handler: 'lightsail-dto-monitor.lambda_handler',
      MemorySize: 512,
      Timeout: 60,
      Environment: {
        Variables: {
          TARGET_TAG_KEY: 'AutoStop',
          TARGET_TAG_VALUE: 'true',
          STOP_THRESHOLD_PERCENT: '100',
          DRY_RUN: 'true',
          COUNT_BOTH_DIRECTIONS: 'true',
          SEND_DRY_RUN_ALERTS: 'false',
          REPORT_TIMEZONE: 'Asia/Shanghai',
        },
      },
    });
  });

  test('creates an email subscription for notifications', () => {
    template.hasResourceProperties('AWS::SNS::Subscription', {
      Protocol: 'email',
      Endpoint: 'ops@example.com',
    });
  });

  test('runs enforcement every minute and weekly report every Sunday', () => {
    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'rate(1 minute)',
    });

    template.hasResourceProperties('AWS::Events::Rule', {
      ScheduleExpression: 'cron(0 1 ? * SUN *)',
    });
  });
});
