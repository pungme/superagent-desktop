# 2.1.37-beta.13

- **The disk clean acts before agents run out of space:** when the disk is low, Superagent keeps one Xcode build cache per project and clears the spare copies agents leave for each working folder (2-5 GB each) once nothing has used them for 20 minutes, instead of waiting 3 hours. Under 20 GB free any build cache unused for 20 minutes goes, since Xcode rebuilds it. It also clears old leftovers in the temp folder (test copies of data, scratch folders). Never a cache a build is using, never your own files.
