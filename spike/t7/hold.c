#include <stdio.h>
#include <string.h>
#include <unistd.h>
int main(void){ char s[64]; /* built at runtime so it is not a literal on disk */
  snprintf(s,sizeof s,"%s-%s-%d","SECRET","LABEL",9042); printf("ready %d\n",getpid()); fflush(stdout); sleep(600); return (int)strlen(s); }
