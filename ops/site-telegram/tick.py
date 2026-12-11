"""Dedicated VPS clock. No Telegram token, customer data, retries or redirects here."""
import http.client
import json
import os
from pathlib import Path
import sys


def request(conn, secret, probe):
    conn.request('GET' if probe else 'POST', '/api/cron/site-telegram',
                 headers={'Authorization': 'Bearer ' + secret, 'Accept': 'application/json'})
    response = conn.getresponse()
    if response.status not in (200, 503):
        print('site-telegram HTTP', response.status)
        return False
    info = json.loads(response.read(2048))
    fields = ('pending', 'retrying', 'unknown', 'overdue') + (() if probe else ('processed',))
    if not isinstance(info, dict) or any(type(info.get(k)) is not int or info[k] < 0 for k in fields):
        print('site-telegram invalid health response')
        return False
    if probe:
        print('site-telegram ready=', info.get('ready') is True, 'durable_producers=', info.get('producer') is True)
    if probe or response.status != 200 or info.get('processed'):
        print('site-telegram', *(f'{k}={info[k]}' for k in fields))
    return response.status == 200 and not any(info[k] for k in ('retrying', 'unknown', 'overdue')) and (not probe or info.get('ready') is True)


def main():
    args = sys.argv[1:]
    if args not in ([], ['--probe']):
        return 2
    conn = http.client.HTTPSConnection('www.cartoonova.com', timeout=95)
    try:
        secret = (Path(os.environ['CREDENTIALS_DIRECTORY']) / 'site-telegram-drain').read_text().strip()
        if not secret:
            return 1
        return 0 if request(conn, secret, bool(args)) else 1
    except (OSError, ValueError, KeyError, http.client.HTTPException):
        print('site-telegram sweep unavailable', file=sys.stderr)
        return 1
    finally:
        conn.close()

# Telegram désactivé.
# if __name__ == '__main__':
#     sys.exit(main())
