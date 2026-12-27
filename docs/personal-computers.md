# Connect a computer to EducUp OS

Use the browser, installed web app or optional desktop app to manage the same computer. The computer must be awake and connected. Commands can run without an open chat window. Screenshot and desktop tools also need the user's unlocked graphical session and the applicable system permissions. A successful terminal command doesn't establish permission to see the screen.

## Install as the person who will run the agents

The installation scripts come from EducUp OS. The server validates the signed release descriptor for this platform and version. The script verifies the download before installing it in your account. You can save and inspect the script first. Do not run it as root or as a Windows administrator.

On x64 Linux or Intel or Apple silicon macOS, open a terminal.

```sh
curl -fsS https://os.educup.io/api/machines/educup-os.sh | sh
export PATH="$HOME/.local/bin:$PATH"
```

Add that PATH line to your shell profile if needed. On x64 Windows, open PowerShell.

```powershell
$installer = (Invoke-WebRequest -UseBasicParsing https://os.educup.io/api/machines/educup-os.ps1).Content
& ([scriptblock]::Create($installer))
```

If the computer is already listed, check the migration instructions first. Otherwise pair and confirm in the browser. Check the server and workspace on the confirmation screen. Use `--no-exec` at login to start with command execution disabled. `login` alone doesn't enable automatic startup.

```sh
educup-os login --server https://os.educup.io
educup-os start
educup-os doctor
```

In **Settings → Computers**, check that the same computer is online. To keep it connected after signing in to the operating system, run `educup-os service install`. A second `start` is safe. For another workspace use `login --new`. Obtain each local ID with `educup-os status` and include `--workspace ID` in commands if you have several pairings. A workspace ID selects a local profile, never an organization name or a credential. Separate OS users have separate pairings.

## Everyday use

- `status --json` and `doctor --json` report connection, service, version and recovery information. Check the network if reconnecting, the service manager if stopped, system permissions for screen control and the pairing in Computers after revocation. On Linux a missing graphical session does not prevent headless execution. Screen readiness on other platforms must be confirmed in the graphical session.
- `folders list` and `tools list` show grants. Use `folders allow PATH`, `folders remove PATH`, `tools enable TOOL` or `tools disable TOOL` for deliberate changes. Review changes before enabling commands. Existing approvals and sharing rules still apply. Restart an idle computer after changing offline configuration.
- `stop` stops the connection until you start it or sign in with startup enabled. `restart` reconnects it. Complete active tasks and close running tool sessions first.
- `service install` starts the connection and enables user-level systemd, a LaunchAgent, or a limited interactive Windows scheduled task. It requires a working user login session. `service uninstall` stops that service and disables automatic startup while keeping the pairing. After a manual start, use `stop`.
- `update` stages a newer signed runner if one exists. Activation waits for idle and a welcome from the server. The supervisor falls back when the trial fails. `status` shows the running version, which may be newer than the installed launcher. Reinstall the launcher to update the command help or installer.
- `logout` revokes the pairing and clears its local sign-in after server confirmation. A network failure leaves the pairing available for retry. `forget --confirm` removes signed-out standalone profile data, leaving the working directory intact. It refuses to delete adopted homes. Do not publish the migration preview, service logs or configuration.

Windows always runs the task with the interactive user's limited token. Installing from a different shell can give the installer a different token. The registration explicitly allows the same account to read, run and remove its own task, including when the server revokes the pairing. If the scheduler refuses removal, `doctor` keeps showing startup as enabled. Retry `service uninstall --workspace ID` from that user's account after checking Task Scheduler.

## Check startup after a restart

Sign in to the same operating system account that installed the service. Leave the desktop app closed and run `educup-os status --workspace ID`, followed by `educup-os doctor --workspace ID`. Confirm the original computer appears once and connects without a second login. For an offline computer, check the server address, network, sleep settings and the user login service. On Windows allow Task Scheduler time to finish starting the task. Do not pair again to troubleshoot a stopped service.

A successful command check does not prove screen access. Test an approved command first. Then, in an unlocked graphical session, check the screen and accessibility permissions of the program that runs the task. If those permissions are absent, keep using command-only access until you want to enable the desktop tools.

## Move a previously paired computer

Run `educup-os migrate` to preview eligible desktop and terminal homes. For a custom directory use `educup-os migrate --from PATH`. Check the machine, server and workspace. Close the previous app or stop its process after active work finishes. Run `educup-os migrate --from PATH --apply` for just the reviewed path. If interrupted, repeat this exact command. The CLI records a restricted backup in that directory and retains the device identity, account files and grants in place. Never delete or move the old data directory while adopted. An unrelated upstream installation must stay separate. If verification fails, leave that directory untouched and check the original computer before pairing again.

Run `educup-os status`, then `educup-os start --workspace ID` or `educup-os service install --workspace ID`. To undo adoption, run `service uninstall`, `stop`, then `rollback` with the same workspace ID **before** signing out. This restores verified startup settings and keeps current credentials and permissions. It does not roll back a software release.

## Compatibility and removal

Standalone user services use `~/.educup-os/orgs` by default (`EDUCUP_OS_HOME` selects the root). The optional `educup-os-desktop` attaches to the service. Closing or removing desktop leaves it installed. Keep desktop and CLI on compatible releases. Starting with runner 0.16, the personal launcher uses `educup-os`. Legacy `agentes-runner` binaries and server commands retain their original behavior during the transition. New EducUp OS desktop links use `educupos://`. The desktop app can still read legacy `agenteschat://` links delivered to it, but does not take ownership of the upstream scheme. Mobile handlers and saved MCP tool IDs are unchanged. Retain these readers throughout the 0.16 series and review actual usage before retiring any alias.

Before deleting the launcher, disable startup and stop every managed workspace. Roll back adopted homes if moving back, or log out of pairings you want to revoke. Check the installation path. Only remove the installed `educup-os` and `.educup-os-installed` files in `~/.local/bin` or `educup-os.exe` and its marker in `%LOCALAPPDATA%\EducUpOS\bin`. Remove any corresponding PATH entry you added if no longer needed.

## Local comparison and platform checks

With the signed [0.17.2 Linux x64 runner](https://github.com/educup/educup-os/releases/tag/runner-v0.17.2), run `bun scripts/standalone-computer-benchmark.ts /path/to/runner-linux-x64`. The fixture uses a temporary home, a local WebSocket server and the same binary in both modes. It measures spawn to the first authenticated hello, then waits five seconds and samples an idle 15-second interval. CPU is a percentage of one logical core. Proportional resident memory includes the supervisor in service mode. It excludes the fixture, the desktop window and web renderer in both modes.

On December 27, 2026 UTC, four runs per mode, reversing the order after each pair, on a shared Linux machine gave these results. Startup and CPU are medians. This sample measures the connection components only. It does not predict network latency, power use or the memory savings of closing a particular desktop.

| Connection | Processes | Startup | Memory (PSS) | Idle CPU |
| --- | ---: | ---: | ---: | ---: |
| Desktop-managed runner | 1 | 328 ms | 45.0–45.2 MiB | 0.07% |
| Independent supervisor and worker | 2 | 43 ms | 48.9–49.3 MiB | 0.13% |

`bun scripts/standalone-computer-smoke.ts /path/to/runner-<platform> --login-service` exercises an isolated pairing and an actual startup registration under the current user. Use a signed-in test user. Without the flag it runs detached and leaves the operating system service manager alone. On Linux x64 (native), Apple silicon macOS and Windows x64 (bundled JavaScript) the manager installed, started and removed the test entry. A dropped socket reconnected, an unauthorized command failed, a permitted command ran once, and logout and profile cleanup finished. The Windows test needed extra time for Task Scheduler. The service test does not sign out the OS user, physically reboot a computer, approve screen control or uninstall an existing desktop application.

# Conectar una computadora a EducUp OS

Puedes administrar la misma computadora desde el navegador, la aplicación web instalada o la aplicación de escritorio. La computadora debe estar encendida y conectada. Para ejecutar comandos puedes cerrar las ventanas de chat. Para capturar la pantalla o controlar el escritorio también necesitas una sesión gráfica desbloqueada y los permisos del sistema.

## Instalar y vincular

Usa tu cuenta normal, sin privilegios de administrador. El servidor verifica la firma de la versión y el instalador comprueba la descarga. Puedes guardar y revisar el instalador antes de ejecutarlo. En Linux x64 o macOS con Intel o Apple silicon, abre la terminal.

```sh
curl -fsS https://os.educup.io/api/machines/educup-os.sh | sh
export PATH="$HOME/.local/bin:$PATH"
```

Si hace falta, añade la línea de PATH al perfil de tu terminal. En Windows x64, abre PowerShell.

```powershell
$installer = (Invoke-WebRequest -UseBasicParsing https://os.educup.io/api/machines/educup-os.ps1).Content
& ([scriptblock]::Create($installer))
```

Si la computadora ya aparece en tu espacio, revisa primero la migración. En una instalación nueva, comprueba el servidor y el espacio al confirmar en el navegador. Puedes añadir `--no-exec` al primer comando para empezar sin permiso de ejecutar comandos.

```sh
educup-os login --server https://os.educup.io
educup-os start
educup-os doctor
```

Comprueba en **Ajustes → Computadoras** que esté en línea. Ejecuta `educup-os service install` si quieres que se conecte automáticamente cuando inicies sesión en el sistema. Para añadir otro espacio usa `educup-os login --new`. Consulta los identificadores locales con `educup-os status` y añade `--workspace ID` a cada comando si tienes varios espacios.

## Administrar o quitar la conexión

- Usa `educup-os doctor` si está desconectada. Si pierde la red, se reconectará automáticamente. Comprueba los permisos del sistema si necesitas usar la pantalla. Consulta `educup-os folders list` y `educup-os tools list` antes de cambiar el acceso.
- `educup-os stop` detiene la conexión. `educup-os start` vuelve a iniciarla. `educup-os restart` la reinicia. Termina el trabajo activo antes de detenerla.
- `educup-os update` descarga y verifica la actualización. Espera a que el equipo esté libre y vuelve a la versión anterior si la nueva no se conecta.
- `educup-os service uninstall` desactiva el inicio automático y detiene el servicio. Si lo iniciaste manualmente, usa `educup-os stop`. Puedes cerrar o desinstalar la aplicación de escritorio sin perder el servicio independiente.
- `educup-os logout` revoca el vínculo. Si falla la conexión, vuelve a intentarlo. `educup-os forget --confirm` elimina el perfil independiente después de cerrar sesión. Conserva tus archivos de trabajo y rechaza el borrado de directorios migrados.
- Antes de desinstalar el comando, detén todos los espacios y desactiva su inicio automático. Elimina solo el ejecutable instalado y su archivo `.educup-os-installed` en `~/.local/bin` o `%LOCALAPPDATA%\EducUpOS\bin`.

## Comprobar el inicio después de reiniciar

Entra con la misma cuenta del sistema que instaló el servicio. Deja cerrada la aplicación de escritorio y ejecuta `educup-os status --workspace ID` y después `educup-os doctor --workspace ID`. Comprueba que el equipo original aparezca una sola vez y se conecte por sí solo. Si sigue desconectado, revisa la dirección del servidor, la red, la suspensión y el servicio de inicio de sesión. En Windows, dale tiempo al Programador de tareas para iniciar el servicio. Si se detuvo, puedes volver a iniciarlo sin repetir la vinculación.

Prueba primero un comando autorizado. Para comprobar el acceso al escritorio, desbloquea la sesión gráfica y revisa los permisos de pantalla y accesibilidad del programa que ejecuta la tarea. Puedes seguir usando solo los comandos mientras esos permisos estén desactivados.

## Migrar sin duplicar el equipo

Revisa `educup-os migrate` o `educup-os migrate --from RUTA`. Confirma que el servidor, el espacio y la computadora sean correctos. Cierra la aplicación anterior o detén el proceso cuando termine el trabajo. Ejecuta `educup-os migrate --from RUTA --apply` solo para la ruta elegida. Si se interrumpe, repite ese comando. Se conservan la identidad, las cuentas y los permisos en su directorio original. No borres ese directorio ni compartas la vista previa, los registros o los archivos de configuración. Para volver atrás antes de cerrar sesión, ejecuta `educup-os service uninstall`, `educup-os stop` y `educup-os rollback` con el mismo `--workspace ID`. Se recupera el arranque anterior y se conservan los permisos vigentes.
