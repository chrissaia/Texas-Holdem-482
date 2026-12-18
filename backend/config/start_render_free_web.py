import os
import signal
import subprocess
import sys
import time


def stop_processes(processes):
    for process in processes:
        if process.poll() is None:
            process.terminate()

    for process in processes:
        try:
            process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            process.kill()
            process.wait()


def main():
    stopping = False
    processes = []

    def handle_signal(_signum, _frame):
        nonlocal stopping
        stopping = True

    signal.signal(signal.SIGTERM, handle_signal)
    signal.signal(signal.SIGINT, handle_signal)

    subprocess.run(
        [sys.executable, "manage.py", "migrate", "--noinput"],
        check=True,
    )
    subprocess.run(
        [sys.executable, "manage.py", "bootstrap_admin"],
        check=True,
    )

    commands = [
        [sys.executable, "manage.py", "watch_poker_turns"],
        [
            sys.executable,
            "-m",
            "daphne",
            "-b",
            "0.0.0.0",
            "-p",
            os.environ.get("PORT", "10000"),
            "config.asgi:application",
        ],
    ]

    try:
        for command in commands:
            processes.append(subprocess.Popen(command))

        while not stopping:
            for process in processes:
                status = process.poll()
                if status is not None:
                    return status or 1
            time.sleep(0.5)
        return 0
    finally:
        stop_processes(processes)


if __name__ == "__main__":
    sys.exit(main())
