"""Offline regressions for failed-Bot retry policies and AI response handling."""
import asyncio
import contextlib
import io
import sys
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch

from offline_support import TEMP_ROOT
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import allinone as signer


class RetryTests(unittest.IsolatedAsyncioTestCase):
    async def execute(self, policy, outcomes, *, wait=None, scheduled=False, only_bot=None):
        client = types.SimpleNamespace(connect=AsyncMock(), disconnect=AsyncMock(),
                                       is_user_authorized=AsyncMock(return_value=True))
        user = {'name': 'Test', 'session': 'test', 'api_id': 1, 'api_hash': 'offline',
                'checkin_retry': policy}
        calls = []

        async def run(item, bot):
            calls.append(bot)
            outcome = outcomes[bot].pop(0)
            if isinstance(outcome, Exception):
                item.defer_retry(outcome)
                outcome = False
            item.result = '🎉 签到成功' if outcome else '❌ 失败'
            item.done = True
            return outcome

        with patch.object(signer, 'TelegramClient', return_value=client), \
                patch.object(signer, 'install_handlers', return_value=AsyncMock()), \
                patch.object(signer, 'get_account_bots', AsyncMock(return_value=list(outcomes))), \
                patch.object(signer, 'run_signer_once', side_effect=run), \
                patch.object(signer, 'get_bot_display_name', AsyncMock(side_effect=lambda c, b: b)), \
                patch.object(signer, 'mark_all_read', AsyncMock()), \
                patch.object(signer.asyncio, 'sleep', wait or AsyncMock()) as sleep, \
                contextlib.redirect_stdout(io.StringIO()) as output:
            result = await signer.run_user(user, '', [], list(outcomes), {}, scheduled=scheduled, only_bot=only_bot)
        return result, calls, sleep, output.getvalue(), client

    async def test_only_failed_bots_are_retried(self):
        result, calls, sleep, output, _ = await self.execute(
            {'mode': 'limited', 'count': 2, 'interval': 30},
            {'@first_bot': [True], '@retry_bot': [False, False, True]})
        self.assertTrue(result)
        self.assertEqual(calls, ['@first_bot', '@retry_bot', '@retry_bot', '@retry_bot'])
        self.assertEqual([call.args[0] for call in sleep.await_args_list[1:]], [30, 30])
        self.assertIn('第 2 次重试', output)

    async def test_retry_limit_counts_additional_rounds(self):
        result, calls, sleep, output, _ = await self.execute(
            {'mode': 'limited', 'count': 2, 'interval': 10}, {'@retry_bot': [False, False, False]})
        self.assertFalse(result)
        self.assertEqual(calls, ['@retry_bot'] * 3)
        self.assertEqual(sleep.await_count, 2)
        self.assertIn('已追加重试 2 次', output)

    async def test_legacy_default_does_not_add_retries(self):
        result, calls, sleep, _, _ = await self.execute({}, {'@retry_bot': [False]})
        self.assertFalse(result)
        self.assertEqual(calls, ['@retry_bot'])
        sleep.assert_not_awaited()

    async def test_until_success_and_independent_schedule(self):
        result, calls, sleep, _, _ = await self.execute(
            {'mode': 'until_success', 'count': 0, 'interval': 5},
            {'@retry_bot': [False, False, False, True], '@other_bot': [True]},
            scheduled=True, only_bot='@retry_bot')
        self.assertTrue(result)
        self.assertEqual(calls, ['@retry_bot'] * 4)
        self.assertEqual(sleep.await_count, 3)

    async def test_cancel_during_retry_wait(self):
        async def stop(delay):
            raise asyncio.CancelledError()
        with self.assertRaises(asyncio.CancelledError):
            await self.execute({'mode': 'until_success', 'count': 0, 'interval': 30},
                               {'@retry_bot': [False]}, wait=stop)

    async def test_floodwait_is_respected(self):
        class FloodWait(Exception):
            seconds = 120
        result, calls, sleep, _, _ = await self.execute(
            {'mode': 'limited', 'count': 1, 'interval': 5}, {'@retry_bot': [FloodWait(), True]})
        self.assertTrue(result)
        self.assertEqual(len(calls), 2)
        self.assertGreaterEqual(sleep.await_args.args[0], 120)

    async def test_old_ai_response_cannot_click_during_new_attempt(self):
        import threading
        started, release = threading.Event(), threading.Event()
        button = types.SimpleNamespace(click=AsyncMock())
        item = signer.BotSigner(None, [], '', '@retry_bot')
        item.active = True
        item.wait_poem_buttons = AsyncMock(return_value={'山':button})
        def solve(*args, **kwargs):
            started.set()
            release.wait(2)
            return ['山']
        with patch.object(signer, 'solve_poem_ai_with_fallback', side_effect=solve), contextlib.redirect_stdout(io.StringIO()):
            task = asyncio.create_task(item.handle_poem(types.SimpleNamespace(), '░'))
            try:
                for _ in range(100):
                    if started.is_set():
                        break
                    await asyncio.sleep(.005)
                self.assertTrue(started.is_set())
                item.reset_for_rerun()
                item.active = True
                item.attempt_started_at = signer.datetime.datetime.now(signer.datetime.timezone.utc)
            finally:
                release.set()
                await asyncio.wait_for(task, 1)
        button.click.assert_not_awaited()


class AIResponseTests(unittest.TestCase):
    text = '请补全诗句\n香炉瀑布遥相望，░崖沓嶂凌░苍。\n出自：李白《庐山谣寄卢侍御虚舟》'
    buttons = ['苍', '回', '泉', '照', '松', '明', '上', '石']

    def client(self, content, reason='stop', *, empty=False):
        choice = types.SimpleNamespace(message=types.SimpleNamespace(content=content), finish_reason=reason)
        return types.SimpleNamespace(chat=types.SimpleNamespace(completions=types.SimpleNamespace(
            create=Mock(return_value=types.SimpleNamespace(choices=[] if empty else [choice])))))

    def solve(self, client):
        with contextlib.redirect_stdout(io.StringIO()) as output:
            answers = signer.solve_poem_ai(self.text, client, 'offline', self.buttons)
        return answers, output.getvalue()

    def test_none_empty_and_missing_choices_are_handled(self):
        for client in (self.client(None), self.client('  '), self.client(None, empty=True)):
            answers, output = self.solve(client)
            self.assertIsNone(answers)
            self.assertIn('AI返回空内容', output)
            self.assertNotIn('NoneType', output)

    def test_truncated_response_is_rejected(self):
        answers, output = self.solve(self.client('["回","苍"]', 'length'))
        self.assertIsNone(answers)
        self.assertIn('输出被截断', output)

    def test_json_answers_and_complete_poem(self):
        for content in ('["回", "苍"]', '香炉瀑布遥相望，回崖沓嶂凌苍苍。'):
            self.assertEqual(self.solve(self.client(content))[0], ['回', '苍'])

    def test_partial_poem_or_unavailable_answer_is_rejected(self):
        for content in ('香炉瀑布遥相望，回崖', '香炉瀑布遥相望，山崖沓嶂凌天苍。', '["回","天"]', '回天苍'):
            self.assertIsNone(self.solve(self.client(content))[0])

    def test_empty_provider_falls_back_without_mutating_model(self):
        first, second = self.client(None), self.client('["回","苍"]')
        with contextlib.redirect_stdout(io.StringIO()):
            answers = signer.solve_poem_ai_with_fallback(self.text, [('first', first), ('second', second)],
                                                         'offline', self.buttons)
        self.assertEqual(answers, ['回', '苍'])
        prompt = second.chat.completions.create.call_args.kwargs['messages'][0]['content']
        self.assertIn('李白《庐山谣寄卢侍御虚舟》', prompt)
        self.assertIn('JSON 字符串数组', prompt)


if __name__ == '__main__':
    unittest.main()
