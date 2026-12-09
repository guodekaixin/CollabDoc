#!/bin/bash
# 使用 JDK 17 + 本地完整路径 Maven，绕开 git-bash 的 mvnw classworlds 问题
JAVA_HOME="C:/Program Files/Java/jdk-17" \
  "C:/Program Files/Java/apache-maven-3.9.16/bin/mvn.cmd" "$@"
