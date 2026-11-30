import { generateTestPassword } from "../../../../integration-tests/utils/passwords";

describe("integration test passwords", () => {
  it("generates distinct passwords and masks each one in GitHub Actions", () => {
    const previous = process.env.GITHUB_ACTIONS;
    process.env.GITHUB_ACTIONS = "true";
    const output = jest
      .spyOn(process.stdout, "write")
      .mockImplementation(() => true);

    try {
      const first = generateTestPassword();
      const second = generateTestPassword();

      expect(first).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(second).toMatch(/^[A-Za-z0-9_-]{32}$/);
      expect(second).not.toBe(first);
      expect(output).toHaveBeenNthCalledWith(1, `::add-mask::${first}\n`);
      expect(output).toHaveBeenNthCalledWith(2, `::add-mask::${second}\n`);
    } finally {
      output.mockRestore();
      if (previous === undefined) {
        delete process.env.GITHUB_ACTIONS;
      } else {
        process.env.GITHUB_ACTIONS = previous;
      }
    }
  });
});
