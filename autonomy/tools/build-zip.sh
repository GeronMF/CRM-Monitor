#!/bin/sh
# Збирає архів для хостингу: autonomy.zip → усередині папка autonomy/ з файлами застосунку.
set -e
cd "$(dirname "$0")/.."
rm -rf build && mkdir -p build/autonomy
cp -R app/. build/autonomy/
rm -f autonomy.zip
(cd build && zip -rq -X ../autonomy.zip autonomy)
rm -rf build
unzip -l autonomy.zip
