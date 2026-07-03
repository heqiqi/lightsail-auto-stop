import * as cdk from 'aws-cdk-lib';
import { Match, Template } from 'aws-cdk-lib/assertions';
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

  test('grants read-only Lightsail permissions in a separate policy statement', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: [
              'lightsail:GetInstanceMetricData',
              'lightsail:GetInstance',
              'lightsail:GetInstances',
            ],
            Effect: 'Allow',
            Resource: '*',
          }),
        ]),
      },
    });
  });

  test('grants StopInstance with aws:RequestedRegion condition', () => {
    template.hasResourceProperties('AWS::IAM::Policy', {
      PolicyDocument: {
        Statement: Match.arrayWith([
          Match.objectLike({
            Action: 'lightsail:StopInstance',
            Effect: 'Allow',
            Resource: '*',
            Condition: {
              StringEquals: {
                'aws:RequestedRegion': { Ref: 'AWS::Region' },
              },
            },
          }),
        ]),
      },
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
