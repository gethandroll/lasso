"""What holds the skills together: each name and link of one in another leads somewhere, each description fits, and the
front door, lasso:lasso, turns nobody away. Run: python3 -m unittest discover -s plugin/tests"""
import os
import re
import unittest

PLUGIN = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SKILLS = os.path.join(PLUGIN, "skills")
NAMES = sorted(os.listdir(SKILLS))
DESCRIPTION_LIMIT = 1024


def read(*path):
    with open(os.path.join(SKILLS, *path), encoding="utf-8") as fh:
        return fh.read()


def pages():
    for folder, _, files in os.walk(PLUGIN):
        for name in files:
            if name.endswith(".md"):
                path = os.path.join(folder, name)
                with open(path, encoding="utf-8") as fh:
                    yield path, fh.read()


def anchors(text):
    return {re.sub(r"[^\w\- ]", "", title.lower()).replace(" ", "-") for title in re.findall(r"^#+ (.+)$", text, re.M)}


class Skills(unittest.TestCase):
    def test_each_skill_is_named_as_its_folder_and_its_description_fits(self):
        for name in NAMES:
            head = read(name, "SKILL.md").split("---\n")[1]
            self.assertEqual(re.search(r"^name: (.+)$", head, re.M).group(1), name)
            self.assertLessEqual(len(re.search(r"^description: (.+)$", head, re.M).group(1)), DESCRIPTION_LIMIT, name)

    def test_every_skill_a_page_names_exists(self):
        for path, text in pages():
            for name in re.findall(r"\blasso:([a-z][a-z-]*)", text):
                self.assertIn(name, NAMES, path)

    def test_every_link_inside_the_plugin_leads_to_a_page_and_a_heading(self):
        for path, text in pages():
            for link in re.findall(r"\]\((?!https?:|#local_)([^)\s]+)\)", text):
                file, _, heading = link.partition("#")
                target = os.path.join(os.path.dirname(path), file) if file else path
                self.assertTrue(os.path.exists(target), f"{path}: {link}")
                if heading:
                    with open(target, encoding="utf-8") as fh:
                        self.assertIn(heading, anchors(fh.read()), f"{path}: {link}")

    def test_without_an_inbox_nobody_is_refused(self):
        self.assertIn("never refuse the work", read("lasso", "SKILL.md"))
        self.assertIn('as [lasso:lasso](../lasso/SKILL.md) says under "Without an inbox"', read("coordinate", "SKILL.md"))
        self.assertIn("do [Without a Lasso](#without-a-lasso) in place of the steps below", read("fan-out", "SKILL.md"))


if __name__ == "__main__":
    unittest.main()
