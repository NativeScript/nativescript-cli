/**
 * The app's exe name, without `.exe`. The Windows template renames the assembly of a project
 * named `nativescript` (an app in apps/nativescript), whose managed nativescript.dll would
 * collide with the runtime's nativescript.dll.
 */
export function getWindowsExecutableName(projectName: string): string {
	return projectName.toLowerCase() === "nativescript"
		? `${projectName}App`
		: projectName;
}
