#include <stdio.h>
#include <string.h>

int main(int argc, char **argv) {
  if (argc == 2 && strcmp(argv[1], "REVA_TEST_42") == 0) {
    puts("REVA_VERIFIED_OK");
    return 0;
  }
  puts("REVA_TRY_AGAIN");
  return 7;
}
