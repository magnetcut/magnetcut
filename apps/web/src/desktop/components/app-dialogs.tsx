"use client";

import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { AgentBridge } from "@/agent/bridge";
import { EditorCore } from "@/core";
import { useAppDialogsStore } from "../app-dialogs-store";
import { announceExportEnd } from "../export-notice";
import { openProjectFromDisk, saveProjectToDisk } from "../project-files";
import { openOpenedFiles } from "../opened-files";
import { getAppInfo } from "../app-info";
import type { ProbeOptions } from "../probe-checks";
import { checkForUpdatesIfDue, checkForUpdatesNow } from "../updates";
import { AboutDialog } from "./about-dialog";
import { SettingsDialog } from "./settings-dialog";
import { UpdateDialog } from "./update-dialog";
import { CrashReportingPrompt } from "./crash-reporting-prompt";

/** The first check waits for the app to settle after it opens. */
const FIRST_CHECK_DELAY_MS = 10_000;
/** An app left open for days still checks daily: it looks every hour. */
const CHECK_DUE_INTERVAL_MS = 60 * 60 * 1000;

/** About, Settings, updates, agents and the notices of exports' ends: on
 * every page, once, in the root layout. */
export function AppDialogs() {
	const openDialog = useAppDialogsStore((state) => state.openDialog);
	const setOpenDialog = useAppDialogsStore((state) => state.setOpenDialog);
	useNativeMenu();
	useOpenedFiles();
	useDailyUpdateCheck();
	useProbeChecks();
	useExportNotices();

	return (
		<>
			<CrashReportingPrompt />
			<AboutDialog
				isOpen={openDialog === "about"}
				onOpenChange={(open) =>
					setOpenDialog({ dialog: open ? "about" : null })
				}
			/>
			<SettingsDialog
				isOpen={openDialog === "settings"}
				onOpenChange={(open) =>
					setOpenDialog({ dialog: open ? "settings" : null })
				}
			/>
			<UpdateDialog />
			<AgentBridge />
		</>
	);
}

declare global {
	interface Window {
		/** For the web view probe (apps/desktop/src/probe.js). */
		__magnetcutProbe?: (options: ProbeOptions) => Promise<unknown>;
	}
}

/**
 * The editor's own code, run by the web view probe in each system's web view
 * (apps/desktop/src/probe.js): only in the probe's runs, which the desktop
 * app says, and loaded only when the probe asks.
 */
function useProbeChecks() {
	useEffect(() => {
		let isCurrent = true;
		void getAppInfo().then((info) => {
			if (!isCurrent || !info?.probing) return;
			window.__magnetcutProbe = async (options) => {
				const { runProbeChecks } = await import("../probe-checks");
				return runProbeChecks(options);
			};
		});
		return () => {
			isCurrent = false;
			delete window.__magnetcutProbe;
		};
	}, []);
}

/** The macOS menu's own items (apps/desktop/src/menu.rs). */
function useNativeMenu() {
	const router = useRouter();
	useEffect(() => {
		if (!isTauri()) return;
		const unlisten = listen<string>("menu", ({ payload }) => {
			if (payload === "about" || payload === "settings") {
				useAppDialogsStore.getState().setOpenDialog({ dialog: payload });
			}
			if (payload === "check-for-updates") void checkForUpdatesNow();
			if (payload === "open-project") {
				void openProjectFromDisk({ navigate: (url) => router.push(url) });
			}
			if (payload === "save-project") void saveProjectToDisk();
		});
		return () => {
			void unlisten.then((stop) => stop());
		};
	}, [router]);
}

/**
 * Videos and projects opened with MagnetCut (../opened-files.ts): those it
 * started with, then each lot as the desktop app says they've come, one lot at
 * a time.
 */
function useOpenedFiles() {
	const router = useRouter();
	useEffect(() => {
		if (!isTauri()) return;
		let opening = Promise.resolve();
		const open = () => {
			opening = opening
				.then(() => openOpenedFiles({ navigate: (url) => router.push(url) }))
				.catch((error: unknown) =>
					console.error("Couldn't open the files opened with MagnetCut", error),
				);
		};
		open();
		const unlisten = listen("files-opened", open);
		return () => {
			void unlisten.then((stop) => stop());
		};
	}, [router]);
}

/** Each export's end, the panel's or an agent's, said when the window is
 * behind others (../export-notice.ts). */
function useExportNotices() {
	useEffect(() => {
		if (!isTauri()) return;
		return EditorCore.getInstance().project.onExportEnd((end) => {
			announceExportEnd(end).catch((error: unknown) =>
				console.error("Couldn't say the export ended:", error),
			);
		});
	}, []);
}

function useDailyUpdateCheck() {
	useEffect(() => {
		const first = setTimeout(
			() => void checkForUpdatesIfDue(),
			FIRST_CHECK_DELAY_MS,
		);
		const due = setInterval(
			() => void checkForUpdatesIfDue(),
			CHECK_DUE_INTERVAL_MS,
		);
		return () => {
			clearTimeout(first);
			clearInterval(due);
		};
	}, []);
}
