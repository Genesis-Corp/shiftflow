# Running Humanforce in the background

The scheduled task uses wscript to launch PowerShell with its window hidden. The script waits for completion and returns the exit code to Task Scheduler. Browser exports run headlessly, including dry runs. Explicit `-SetupSession` remains visible for human verification.

Humanforce previously rejected headless sessions during live validation. Test a one-day dry run using the installed Windows account and saved session before enabling the new task. If Humanforce rejects the session, inspect the local logs and run `-SetupSession` interactively. If headless access remains unavailable, the scheduled export cannot complete invisibly with this approach. No automatic visible-browser fallback is used.

Updating GitHub alone does not update the Windows checkout or registered task. After updating the checkout, run the installer to register the hidden host, using the existing state directory and Node path. The installer with `-Enable` runs its 21-day preview before registering the enabled task. Existing schedule times remain unchanged.
