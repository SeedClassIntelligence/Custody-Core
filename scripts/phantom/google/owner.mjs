// Owner-side adapter. Never load this in the policy process or web application.
// Only Google's installed CLI authenticates. Its arguments have no agent-supplied text.
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { existsSync } from 'node:fs';
const exec = promisify(execFile);

export function parseGoogleResult(stdout) {
  let data;
  try { data = JSON.parse(stdout); } catch { throw Error('Unexpected Google response'); }
  if (data?.projectId !== 'custody-core' || data.lifecycleState !== 'ACTIVE' ||
      !/^[0-9]{6,20}$/.test(String(data.projectNumber))) throw Error('Unexpected Google project or state');
  return { project: 'custody-core', number: String(data.projectNumber), state: 'ACTIVE' };
}

export async function readProject() {
  const account = process.env.PHANTOM_GOOGLE_ACCOUNT;
  if (!account || !/^[a-z0-9._+-]+@[a-z0-9.-]+$/i.test(account))
    throw Error('Choose an existing Google CLI account in PHANTOM_GOOGLE_ACCOUNT');
  const args = ['projects', 'describe', 'custody-core', '--project=custody-core', '--quiet',
    '--format=json(projectId,projectNumber,lifecycleState)'];
  const env = {};
  for (const name of ['SystemRoot','WINDIR','APPDATA','LOCALAPPDATA','USERPROFILE','HOME','PATH','PATHEXT','TEMP','TMP','LANG'])
    if (process.env[name]) env[name] = process.env[name];
  Object.assign(env, { CLOUDSDK_CORE_ACCOUNT: account, CLOUDSDK_CORE_DISABLE_PROMPTS: '1',
    CLOUDSDK_CORE_DISABLE_USAGE_REPORTING: 'true', CLOUDSDK_CORE_LOG_HTTP: 'false',
    CLOUDSDK_COMPONENT_MANAGER_DISABLE_UPDATE_CHECK: 'true' });
  let file = 'gcloud', argv = args;
  const windows = process.platform === 'win32';
  if (windows) {
    const sdk = join(env.LOCALAPPDATA, 'Google', 'Cloud SDK', 'google-cloud-sdk', 'bin', 'gcloud.cmd');
    if (!existsSync(sdk) || /["%&!^|<>\r\n]/.test(sdk)) throw Error('Expected the installed Google Cloud SDK');
    file = join(env.SystemRoot, 'System32', 'cmd.exe');
    argv = ['/d', '/s', '/c', '""'+sdk+'" projects describe custody-core --project=custody-core --quiet "--format=json(projectId,projectNumber,lifecycleState)""'];
  }
  let output;
  try {
    output = await exec(file, argv, {env, windowsHide:true, windowsVerbatimArguments:windows,
      timeout:45_000, maxBuffer:64*1024, encoding:'utf8'});
  } catch (e) {
    // Never forward a provider error, command line, credentials or diagnostic body.
    if (/reauthentication|invalid_grant|refreshing your current auth|gcloud auth login/i.test(e.stderr))
      throw Error('The selected Google CLI account requires sign-in');
    if (/PERMISSION_DENIED|does not have permission/i.test(e.stderr))
      throw Error('The selected Google account cannot read this project');
    throw Error('Google CLI project read failed');
  }
  return parseGoogleResult(output.stdout);
}
