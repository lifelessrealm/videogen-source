# Reporting security issues

Use [private vulnerability reporting](https://github.com/lifelessrealm/videogen-source/security/advisories/new) to report a security concern. Please include the app version, platform, impact and steps to reproduce with disposable media. Keep credentials, project files, private recordings and access tokens out of reports, logs and public issues.

## Release trust

The current desktop release is the supported version. Use [videogen.fun](https://videogen.fun/) for official installers. The built-in updater validates a signed release manifest and checks the package digest before installing. The embedded verification key is public. A release manifest signature does not establish operating system publisher identity. See the download page for current platform signing status.

The public source repository has no production deploy or signing credentials. Its main branch requires a pull request and successful checks. A maintainer posts the required status for the exact commit after local validation. There is no independent second review requirement. Production builds are kept separate. Forks and community builds do not receive official signing access. Change the update trust configuration before distributing a modified build.

Only import files and projects from sources you trust. Model runtimes, API providers and optional external connections have their own policies. Review the selected provider and the information being sent before approving requests.
