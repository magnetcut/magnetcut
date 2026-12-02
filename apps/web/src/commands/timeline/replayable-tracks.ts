import {
	Command,
	createElementSelectionResult,
	type CommandResult,
} from "@/commands/base-command";
import { EditorCore } from "@/core";
import type { ElementRef, SceneTracks } from "@/timeline";

/**
 * A command that makes clips with new ids (paste, duplicate, split). Undone,
 * the tracks go back to as they were; redone, they're as it made them, the
 * same ids, as the steps after it in the history refer to them. It's run
 * again only if the tracks changed in between.
 */
export abstract class ReplayableTracksCommand extends Command {
	private savedState: SceneTracks | null = null;
	private madeState: SceneTracks | null = null;

	/** The clips it made, selected once it's done or redone. */
	protected abstract getMadeElements(): ElementRef[];

	/** The tracks as they are, kept for undo: what it changes. */
	protected startTracks(): SceneTracks {
		this.savedState = EditorCore.getInstance().scenes.getActiveScene().tracks;
		return this.savedState;
	}

	/** The tracks it made, kept for redo and put on the timeline. */
	protected finishTracks({
		tracks,
	}: {
		tracks: SceneTracks;
	}): CommandResult | undefined {
		this.madeState = tracks;
		EditorCore.getInstance().timeline.updateTracks(tracks);
		return this.getSelectionResult();
	}

	undo(): void {
		if (this.savedState) {
			const editor = EditorCore.getInstance();
			editor.timeline.updateTracks(this.savedState);
		}
	}

	redo(): CommandResult | undefined {
		const editor = EditorCore.getInstance();
		if (
			!this.madeState ||
			editor.scenes.getActiveScene().tracks !== this.savedState
		) {
			return this.execute();
		}
		editor.timeline.updateTracks(this.madeState);
		return this.getSelectionResult();
	}

	private getSelectionResult(): CommandResult | undefined {
		const made = this.getMadeElements();
		if (made.length > 0) {
			return createElementSelectionResult(made);
		}
		return undefined;
	}
}
