import * as cdk from 'aws-cdk-lib';
import { Construct } from 'constructs';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subscriptions from 'aws-cdk-lib/aws-sns-subscriptions';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import * as events from 'aws-cdk-lib/aws-events';
import * as targets from 'aws-cdk-lib/aws-events-targets';
import * as logs from 'aws-cdk-lib/aws-logs';

export interface LightsailAutoStopStackProps extends cdk.StackProps {
  readonly notificationEmail: string;
  readonly targetTagKey?: string;
  readonly targetTagValue?: string;
  readonly stopThresholdPercent?: number;
  readonly dryRun?: boolean;
  readonly countBothDirections?: boolean;
  readonly sendDryRunAlerts?: boolean;
  readonly reportTimezone?: string;
}

export class LightsailAutoStopStack extends cdk.Stack {
  constructor(scope: Construct, id: string, props: LightsailAutoStopStackProps) {
    super(scope, id, props);

    const targetTagKey = props.targetTagKey ?? 'AutoStop';
    const targetTagValue = props.targetTagValue ?? 'true';
    const stopThresholdPercent = props.stopThresholdPercent ?? 100;
    const dryRun = props.dryRun ?? true;
    const countBothDirections = props.countBothDirections ?? true;
    const sendDryRunAlerts = props.sendDryRunAlerts ?? false;
    const reportTimezone = props.reportTimezone ?? 'Asia/Shanghai';

    const snsTopic = new sns.Topic(this, 'LightsailQuotaNotification');
    snsTopic.addSubscription(new subscriptions.EmailSubscription(props.notificationEmail));

    const functionName = `${this.stackName}-lightsail-dto-monitor`;

    new logs.LogGroup(this, 'LightsailDtoMonitorLogGroup', {
      logGroupName: `/aws/lambda/${functionName}`,
      retention: logs.RetentionDays.TWO_WEEKS,
      removalPolicy: cdk.RemovalPolicy.DESTROY,
    });

    const lightsailDtoMonitorLambda = new lambda.Function(this, 'LightsailDtoMonitor', {
      functionName,
      runtime: lambda.Runtime.PYTHON_3_11,
      code: lambda.Code.fromAsset('lambda'),
      handler: 'lightsail-dto-monitor.lambda_handler',
      memorySize: 512,
      timeout: cdk.Duration.seconds(60),
      environment: {
        SNS_TOPIC_ARN: snsTopic.topicArn,
        TARGET_TAG_KEY: targetTagKey,
        TARGET_TAG_VALUE: targetTagValue,
        STOP_THRESHOLD_PERCENT: stopThresholdPercent.toString(),
        DRY_RUN: dryRun.toString(),
        COUNT_BOTH_DIRECTIONS: countBothDirections.toString(),
        SEND_DRY_RUN_ALERTS: sendDryRunAlerts.toString(),
        REPORT_TIMEZONE: reportTimezone,
      }
    });

    // Read-only Lightsail permissions: low risk, needed to discover and inspect instances
    lightsailDtoMonitorLambda.addToRolePolicy(
      new iam.PolicyStatement({
        resources: ['*'],
        actions: [
          'lightsail:GetInstanceMetricData',
          'lightsail:GetInstance',
          'lightsail:GetInstances',
        ],
      })
    );

    // Write permission: StopInstance requires resources: '*' because Lightsail does not
    // support ARN-based resource restrictions. We limit the blast radius by restricting
    // the action to the current deployment region via aws:RequestedRegion.
    lightsailDtoMonitorLambda.addToRolePolicy(
      new iam.PolicyStatement({
        resources: ['*'],
        actions: [
          'lightsail:StopInstance',
        ],
        conditions: {
          StringEquals: {
            'aws:RequestedRegion': this.region,
          },
        },
      })
    );

    snsTopic.grantPublish(lightsailDtoMonitorLambda);

    new events.Rule(this, 'MonitorLightsailEveryMinute', {
      schedule: events.Schedule.rate(cdk.Duration.minutes(1)),
      targets: [
        new targets.LambdaFunction(lightsailDtoMonitorLambda, {
          event: events.RuleTargetInput.fromObject({ action: 'enforce' }),
        }),
      ],
    });

    new events.Rule(this, 'WeeklyLightsailTrafficReport', {
      // EventBridge cron uses UTC. 01:00 UTC is 09:00 in Asia/Shanghai.
      schedule: events.Schedule.cron({ minute: '0', hour: '1', weekDay: 'SUN' }),
      targets: [
        new targets.LambdaFunction(lightsailDtoMonitorLambda, {
          event: events.RuleTargetInput.fromObject({ action: 'weekly-report' }),
        }),
      ],
    });

    new cdk.CfnOutput(this, 'LambdaFunc', { value: lightsailDtoMonitorLambda.functionArn });
    new cdk.CfnOutput(this, 'SNSTopicArn', { value: snsTopic.topicArn });
    new cdk.CfnOutput(this, 'TargetTag', { value: `${targetTagKey}=${targetTagValue}` });
  }
}
