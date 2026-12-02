import { describe, expect, test } from "bun:test";
import type { CommandResult } from "@/commands";
import { ReplayableTracksCommand } from "@/commands/timeline/replayable-tracks";
import type { ElementRef } from "@/timeline";
import { generateUUID } from "@/utils/id";
import { allElements, clip, openEditor, tracksWith } from "./editor";

/** Adds a clip with a new id to the main track, after the others. */
class AddClipCommand extends ReplayableTracksCommand {
	runs = 0;
	private made: ElementRef[] = [];

	execute(): CommandResult | undefined {
		this.runs += 1;
		const tracks = this.startTracks();
		const id = generateUUID();
		const start = 10 * tracks.main.elements.length;
		this.made = [{ trackId: "main", elementId: id }];
		return this.finishTracks({
			tracks: {
				...tracks,
				main: {
					...tracks.main,
					elements: [...tracks.main.elements, clip({ id, start, length: 1 })],
				},
			},
		});
	}

	protected getMadeElements(): ElementRef[] {
		return this.made;
	}
}

describe("a command redone", () => {
	test("puts back what it made, the same ids, and selects it", () => {
		const editor = openEditor({ tracks: tracksWith({}) });
		const command = new AddClipCommand();
		const done = command.execute();
		const made = editor.scenes.getActiveScene().tracks;
		const [{ element }] = allElements({ editor });
		expect(done?.selection?.selectedElements).toEqual([
			{ trackId: "main", elementId: element.id },
		]);

		command.undo();
		expect(allElements({ editor })).toHaveLength(0);

		const redone = command.redo();
		expect(command.runs).toBe(1);
		expect(editor.scenes.getActiveScene().tracks).toBe(made);
		expect(redone).toEqual(done);
	});

	test("runs again if the tracks changed since the undo", () => {
		const editor = openEditor({ tracks: tracksWith({}) });
		const command = new AddClipCommand();
		command.execute();
		const [{ element: first }] = allElements({ editor });
		command.undo();

		const tracks = editor.scenes.getActiveScene().tracks;
		editor.timeline.updateTracks({
			...tracks,
			main: {
				...tracks.main,
				elements: [clip({ id: "other", start: 0, length: 5 })],
			},
		});
		command.redo();
		expect(command.runs).toBe(2);
		const ids = allElements({ editor }).map(({ element }) => element.id);
		expect(ids).toHaveLength(2);
		expect(ids[0]).toBe("other");
		expect(ids[1]).not.toBe(first.id);
	});
});
