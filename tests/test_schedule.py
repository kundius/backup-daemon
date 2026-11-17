import unittest
from datetime import datetime

from backup.schedule import ScheduleError, last_slot, parse_schedule, slot_stamp


class ScheduleTests(unittest.TestCase):
    def test_daily_before_time_uses_yesterday(self):
        schedule = parse_schedule("daily", "03:30")
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 12, 2, 0)), datetime(2026, 11, 11, 3, 30))

    def test_daily_after_time_uses_today(self):
        schedule = parse_schedule("daily", "03:30")
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 12, 4, 0)), datetime(2026, 11, 12, 3, 30))

    def test_weekly_uses_last_sunday(self):
        schedule = parse_schedule("weekly", "sun 04:00")
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 12, 10, 0)), datetime(2026, 11, 8, 4, 0))

    def test_weekly_same_day_before_time_uses_previous_week(self):
        schedule = parse_schedule("weekly", "thu 09:00")
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 12, 8, 0)), datetime(2026, 11, 5, 9, 0))

    def test_monthly(self):
        schedule = parse_schedule("monthly", "1 05:00")
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 12, 10, 0)), datetime(2026, 11, 1, 5, 0))
        self.assertEqual(last_slot(schedule, datetime(2026, 11, 1, 4, 0)), datetime(2026, 10, 1, 5, 0))

    def test_invalid_values(self):
        with self.assertRaises(ScheduleError):
            parse_schedule("daily", 210)  # YAML прочитал 03:30 без кавычек
        with self.assertRaises(ScheduleError):
            parse_schedule("weekly", "funday 04:00")
        with self.assertRaises(ScheduleError):
            parse_schedule("monthly", "31 04:00")
        with self.assertRaises(ScheduleError):
            parse_schedule("daily", "25:00")

    def test_stamps(self):
        self.assertEqual(slot_stamp("daily", datetime(2026, 11, 12, 3, 0)), "2026-11-12")
        self.assertEqual(slot_stamp("weekly", datetime(2026, 11, 8, 4, 0)), "2026-W45")
        self.assertEqual(slot_stamp("monthly", datetime(2026, 11, 1, 5, 0)), "2026-11")


if __name__ == "__main__":
    unittest.main()
