/**
 * The local lab as a process, with a fake model and no containers: for `host`
 * rows tried by hand and by the tests. It never lists or removes a real
 * container, which another lab on this machine may hold.
 */
import { serve } from "../lab.ts";
import { fakeModel } from "./fake-model.ts";

await serve(fakeModel(), {
	ready: async () => {},
	slots: 1,
	sandbox: () => {
		throw new Error("the fake host has no containers");
	},
	list: async () => [],
	remove: async () => {},
	end: async () => {},
});
